/**
 * Key Club — random draw result emails.
 *
 * When an officer clicks Draw on an event (supabase/014_signup_draw.sql),
 * the database queues one row per person in draw_emails:
 *
 *   picked     "You're in!"            got a spot in the draw
 *   alternate  "You're alternate #2"   didn't get in this time, number in line
 *   promoted   "A spot opened up"      someone dropped out, the next alternate moved up
 *
 * This file sends them. It has NO trigger of its own: processEventReminders()
 * in EventReminders.gs calls processDrawEmails() on its once-a-minute run,
 * so there's one poll, not two, against the Apps Script daily runtime quota.
 *
 * SETUP: add this file to the SAME Apps Script project as EventReminders.gs.
 * It uses that file's helpers (erFetch_, erWhen_, erLogo_ ...) and the same
 * SUPABASE_URL / SUPABASE_SERVICE_KEY script properties. Then:
 *   1. Run supabase/014_signup_draw.sql in Supabase
 *   2. Paste the updated EventReminders.gs too (it now calls this file)
 *   3. With DR_SEND_TO_MEMBERS = false, run a draw on a test event, then run
 *      processDrawEmails() here: up to 3 samples come to you, labelled
 *   4. Set DR_SEND_TO_MEMBERS = true. Draw results now go out within a minute.
 *
 * Before sending, each email re-checks the person's current status, so
 * nobody gets "you're alternate #3" after they've already been moved up.
 */

// true  = every person gets their own email.
// false = TEST: samples (real names and data) go to ER_TEST_RECIPIENTS from
//         EventReminders.gs, or to you, labelled with who they were for.
var DR_SEND_TO_MEMBERS = false;
var DR_TEST_LIMIT = 3;
// Emails sent per run. A run must finish inside Apps Script's 6 minutes.
var DR_BATCH = 60;

/** Called every minute from processEventReminders(). Safe to run by hand. */
function processDrawEmails() {
  drRecoverStuck_();
  var queued = erFetch_('/rest/v1/draw_emails?select=*&status=eq.queued&order=created_at&limit=' + DR_BATCH);
  if (!queued || queued.length === 0) return;

  var claimed = drClaim_(queued.map(function (q) { return q.id; }));
  if (claimed.length === 0) return;

  var settings = erSettings_();
  var logo = erLogo_(settings);
  var testing = !DR_SEND_TO_MEMBERS;
  var testTo = (typeof ER_TEST_RECIPIENTS !== 'undefined' && ER_TEST_RECIPIENTS.length)
    ? ER_TEST_RECIPIENTS : [Session.getEffectiveUser().getEmail()];
  var samples = 0;

  var posts = {};
  var sent = 0;
  var failures = [];

  claimed.forEach(function (row) {
    try {
      var post = posts[row.post_id] || (posts[row.post_id] = erPost_(row.post_id));
      var person = drPerson_(row);
      if (!person) return drFinish_(row.id, 'cancelled', 'Not a member anymore, or left the event.');

      var still = drStillTrue_(row);
      if (!still.ok) return drFinish_(row.id, 'cancelled', still.why);
      if (row.kind === 'alternate') row.alternate_no = still.alternateNo || row.alternate_no;

      if (MailApp.getRemainingDailyQuota() < (testing ? testTo.length : 1)) {
        // Put it back; the next run after the quota resets picks it up.
        return drFinish_(row.id, 'queued', 'Waiting for the Gmail daily limit to reset.');
      }

      var mail = buildDrawEmail_(person, post, row, settings, logo);
      var options = erMailOptions_(mail, settings);
      if (testing) {
        if (samples >= DR_TEST_LIMIT) return drFinish_(row.id, 'sent', 'TEST MODE: not emailed (sample limit).');
        testTo.forEach(function (addr) {
          MailApp.sendEmail(addr, '[TEST for ' + person.full_name + '] ' + mail.subject, mail.text, options);
        });
        samples++;
        drFinish_(row.id, 'sent', 'TEST MODE: sample went to ' + testTo.join(', ') + '.');
      } else {
        MailApp.sendEmail(person.email, mail.subject, mail.text, options);
        sent++;
        drFinish_(row.id, 'sent', null);
      }
    } catch (err) {
      failures.push(row.id + ': ' + err.message);
      drFinish_(row.id, 'failed', err.message);
    }
  });

  if (sent || failures.length) drLogRun_(sent, failures);
}

/** Logs what's queued and who it would go to. Sends nothing. */
function previewDrawEmails() {
  var queued = erFetch_('/rest/v1/draw_emails?select=*,profile:profiles!user_id(full_name,email)' +
    '&status=eq.queued&order=created_at&limit=100');
  if (!queued.length) { Logger.log('Nothing queued. Run a draw on an event first.'); return; }
  queued.forEach(function (q) {
    Logger.log('%s  %s <%s>%s', q.kind, q.profile && q.profile.full_name, q.profile && q.profile.email,
      q.alternate_no ? ' (#' + q.alternate_no + ')' : '');
  });
}

// ---------------------------------------------------------------------------
// Supabase
// ---------------------------------------------------------------------------

/** queued -> sending, only for rows still queued. Returns the claimed rows. */
function drClaim_(ids) {
  var rows = erFetch_('/rest/v1/draw_emails?status=eq.queued&id=in.(' + ids.join(',') + ')', {
    method: 'patch',
    payload: JSON.stringify({ status: 'sending', claimed_at: new Date().toISOString() }),
  });
  return rows || [];
}

function drFinish_(id, status, detail) {
  var body = { status: status, detail: detail ? String(detail).slice(0, 1000) : null };
  if (status === 'sent' || status === 'failed' || status === 'cancelled') body.sent_at = new Date().toISOString();
  erFetch_('/rest/v1/draw_emails?id=eq.' + id, { method: 'patch', payload: JSON.stringify(body) });
}

/** A run that timed out leaves rows on "sending". Fail them after 15 minutes. */
function drRecoverStuck_() {
  var cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  erFetch_('/rest/v1/draw_emails?status=eq.sending&claimed_at=lt.' + encodeURIComponent(cutoff), {
    method: 'patch',
    payload: JSON.stringify({
      status: 'failed',
      sent_at: new Date().toISOString(),
      detail: 'Stopped partway (timed out).',
    }),
  });
}

/** { email, full_name } if the person is still an active member. */
function drPerson_(row) {
  var p = erFetch_('/rest/v1/profiles?select=email,full_name&id=eq.' + row.user_id)[0];
  if (!p || !p.email) return null;
  var m = erFetch_('/rest/v1/members?select=email,full_name&active=eq.true&email=eq.' +
    encodeURIComponent(p.email))[0];
  return m ? { email: m.email, full_name: m.full_name || p.full_name } : null;
}

/**
 * Is the email still true? picked/promoted need a spot right now; an
 * alternate needs to still be waiting, and gets their CURRENT place in line.
 */
function drStillTrue_(row) {
  var dateFilter = row.occurs_on ? '&occurs_on=eq.' + row.occurs_on : '&occurs_on=is.null';
  var rows = erFetch_('/rest/v1/event_signups?select=user_id,status,draw_rank&post_id=eq.' + row.post_id + dateFilter);
  var mine = rows.filter(function (r) { return r.user_id === row.user_id; })[0];
  if (!mine) return { ok: false, why: 'They left the event before this was sent.' };
  if (row.kind === 'alternate') {
    if (mine.status !== 'waitlist') return { ok: false, why: 'Moved up before this was sent.' };
    var line = rows
      .filter(function (r) { return r.status === 'waitlist' && r.draw_rank != null; })
      .sort(function (a, b) { return a.draw_rank - b.draw_rank; });
    var at = line.map(function (r) { return r.user_id; }).indexOf(row.user_id);
    return { ok: true, alternateNo: at >= 0 ? at + 1 : null };
  }
  if (mine.status !== 'going') return { ok: false, why: 'No longer has a spot.' };
  return { ok: true };
}

function drLogRun_(sent, failures) {
  try {
    erFetch_('/rest/v1/email_log', {
      method: 'post',
      payload: JSON.stringify({
        kind: 'draw_result',
        recipients: sent,
        failures: failures.length,
        detail: failures.slice(0, 20).join(' | ') || null,
      }),
    });
  } catch (err) {
    Logger.log('Could not write email_log: %s', err.message);
  }
}

// ---------------------------------------------------------------------------
// The email: same navy and gold frame as the reminder.
// ---------------------------------------------------------------------------

function buildDrawEmail_(person, post, row, settings, logo) {
  var firstName = String(person.full_name).split(/\s+/)[0];
  var when = erWhen_(post, { occurs_on: row.occurs_on });
  var link = settings.site_url ? settings.site_url.replace(/\/$/, '') + '/post/' + post.slug : null;
  var dateKey = row.occurs_on ||
    (post.starts_at ? Utilities.formatDate(new Date(post.starts_at), ER_TZ, 'yyyy-MM-dd') : '');
  var cantGoLink = link ? link + '?cantgo=1' + (dateKey ? '&date=' + dateKey : '') : null;
  var title = erEsc_(post.title);
  var n = row.alternate_no;

  var copy;
  if (row.kind === 'picked') {
    copy = {
      subject: 'You have been selected: ' + post.title,
      band: 'SELECTED',
      hero: 'SELECTION<br>RESULTS',
      headline: 'You have been selected',
      intro: 'You were selected at random for <b>' + title + '</b>. The event details are below.',
      buttons: [
        { label: 'VIEW EVENT', href: link, primary: true },
        { label: 'I CAN’T GO', href: cantGoLink, primary: false },
      ],
      after: 'If you can no longer attend, please select <b>I can’t go</b> so the spot can be offered to the next member on the waitlist.',
      signoff: 'Thank you,',
    };
  } else if (row.kind === 'promoted') {
    copy = {
      subject: 'A spot is now available for you: ' + post.title,
      band: 'SPOT ASSIGNED',
      hero: 'SELECTION<br>RESULTS',
      headline: 'A spot has been assigned to you',
      intro: 'A selected member has withdrawn from <b>' + title + '</b>, and the spot has been assigned to you from the waitlist.',
      buttons: [
        { label: 'VIEW EVENT', href: link, primary: true },
        { label: 'I CAN’T GO', href: cantGoLink, primary: false },
      ],
      after: 'If you are unable to attend, please select <b>I can’t go</b> so the spot can be offered to the next member.',
      signoff: 'Thank you,',
    };
  } else {
    copy = {
      subject: post.title + ': waitlist position ' + n,
      band: 'WAITLIST POSITION ' + n,
      hero: 'SELECTION<br>RESULTS',
      headline: 'You are number ' + n + ' on the waitlist',
      intro: 'The random selection for <b>' + title + '</b> has been completed. You were not selected this time, ' +
        'and you are number <b>' + n + '</b> on the waitlist.',
      buttons: [{ label: 'VIEW EVENT', href: link, primary: true }],
      after: 'No action is needed. If a spot becomes available, it will be assigned to you automatically and you will be notified by email.',
      signoff: 'Thank you for signing up,',
    };
  }

  var details = [
    ['EVENT', post.title],
    ['DATE', when.long.charAt(0).toUpperCase() + when.long.slice(1)],
    ['TIME', when.timeTile],
  ];
  if (post.location) details.push(['WHERE', post.location]);
  if (when.hours) details.push(['SERVICE HOURS', when.hours]);
  var card =
    '<tr><td style="padding:28px 46px 0;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ' +
    'style="border:1px solid ' + ER_LINE + ';border-top:4px solid ' + ER_NAVY + ';background:#fbfcfd;">' +
    details.map(function (d, i) { return erRow_(d[0], d[1], i === details.length - 1); }).join('') +
    '</table></td></tr>';

  var buttonCells = copy.buttons.filter(function (b) { return b.href; }).map(function (b, i) {
    var style = b.primary
      ? 'background:' + ER_NAVY + ';color:#ffffff;border:2px solid ' + ER_NAVY + ';'
      : 'background:#ffffff;color:' + ER_NAVY + ';border:2px solid ' + ER_NAVY + ';';
    return '<td style="padding:' + (i ? '0 0 0 10px' : '0') + ';">' +
      '<a href="' + erEsc_(b.href) + '" style="display:inline-block;' + style + 'text-decoration:none;' +
      'padding:12px 24px;font-size:13px;letter-spacing:2px;font-weight:900;">' + b.label + '</a></td>';
  }).join('');
  var buttons =
    '<tr><td style="padding:28px 46px 0;">' +
    (buttonCells ? '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>' + buttonCells + '</tr></table>' : '') +
    '<div style="font-size:14px;line-height:1.6;color:' + ER_MUTED + ';margin-top:12px;">' + copy.after + '</div>' +
    '</td></tr>';

  var html =
    '<div style="margin:0;padding:0;background:#e8edf2;font-family:Arial,Helvetica,sans-serif;color:' + ER_INK + ';">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#e8edf2;">' +
    '<tr><td align="center" style="padding:28px 10px 40px;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ' +
    'style="max-width:680px;background:#ffffff;border-collapse:collapse;">' +
    '<tr><td style="height:9px;background:' + ER_GOLD + ';font-size:0;line-height:0;">&nbsp;</td></tr>' +
    '<tr><td style="background:' + ER_NAVY + ';padding:30px 42px 34px;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' +
    '<td valign="middle" width="124">' + erCircleLogo_(logo, 104) + '</td>' +
    '<td valign="middle" style="padding-left:22px;">' +
    '<div style="font-size:11px;letter-spacing:3.5px;font-weight:800;color:' + ER_GOLD +
    ';text-transform:uppercase;margin-bottom:10px;">GCS KEY CLUB</div>' +
    '<div style="font-size:34px;line-height:1.02;font-weight:900;color:#ffffff;letter-spacing:-1px;">' + copy.hero + '</div>' +
    '</td></tr></table></td></tr>' +
    '<tr><td style="background:' + ER_GOLD + ';padding:12px 42px;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' +
    '<td style="font-size:12px;font-weight:900;letter-spacing:2.5px;color:' + ER_NAVY + ';text-transform:uppercase;">' +
    copy.band + '</td>' +
    '<td align="right" style="font-size:12px;font-weight:900;color:' + ER_NAVY + ';">' +
    erEsc_(when.short).toUpperCase() + '</td>' +
    '</tr></table></td></tr>' +
    '<tr><td style="padding:38px 46px 0;">' +
    '<div style="font-size:14px;letter-spacing:2px;font-weight:800;color:' + ER_MUTED + ';text-transform:uppercase;">Hi ' +
    erEsc_(firstName) + ',</div>' +
    '<div style="font-size:32px;line-height:1.12;font-weight:900;color:' + ER_NAVY + ';margin-top:8px;">' +
    erEsc_(copy.headline) + '</div>' +
    '<div style="height:4px;width:58px;background:' + ER_GOLD + ';margin-top:16px;"></div>' +
    '<p style="font-size:16px;line-height:1.65;color:' + ER_BODY + ';margin:18px 0 0;">' + copy.intro + '</p>' +
    '</td></tr>' +
    card + buttons +
    '<tr><td style="padding:30px 46px 0;font-size:16px;line-height:1.6;color:' + ER_BODY + ';">' +
    copy.signoff + '<br><b style="color:' + ER_NAVY + ';">GCS Key Club</b></td></tr>' +
    '<tr><td style="height:40px;font-size:0;line-height:0;">&nbsp;</td></tr>' +
    '<tr><td style="background:' + ER_NAVY + ';padding:24px 46px;">' +
    '<div style="font-size:12px;letter-spacing:2.5px;font-weight:900;color:' + ER_GOLD + ';">' +
    'LEADERSHIP • CHARACTER BUILDING • CARING • INCLUSIVENESS</div>' +
    '<div style="font-size:12px;line-height:1.5;color:#c6d7e4;margin-top:8px;">' +
    'GAONNURI CHRISTIAN SCHOOL • KEY CLUB INTERNATIONAL</div>' +
    '</td></tr>' +
    '</table></td></tr></table></div>';

  var plain = function (s) {
    return String(s).replace(/<br>/g, ' ').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/’/g, "'");
  };
  var text =
    'Hi ' + firstName + ',\n\n' +
    plain(copy.headline) + ' ' + plain(copy.intro) + '\n\n' +
    details.map(function (d) { return d[0].charAt(0) + d[0].slice(1).toLowerCase() + ': ' + d[1]; }).join('\n') + '\n' +
    (link ? '\nView the event: ' + link + '\n' : '') +
    (row.kind !== 'alternate' && cantGoLink ? "Can't go? " + cantGoLink + '\n' : '') +
    '\n' + plain(copy.after) + '\n\n' + plain(copy.signoff) + '\nGCS Key Club\n';

  var mail = { subject: copy.subject, html: html, text: text };
  if (logo && logo.blob) mail.inlineImages = { keyclubLogo: logo.blob };
  return mail;
}
