var BRAND_NAME = 'BusTracker';
var SENDER_NAME = 'BusTracker Operations';
var OWNER_NOTIFY_EMAIL = '';

function doGet() {
  return jsonOut({
    ok: true,
    service: 'BusTracker Email Service',
    actions: ['submitted', 'accepted', 'declined'],
  });
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var data = JSON.parse(raw);

    var props = PropertiesService.getScriptProperties();
    var requiredSecret = props.getProperty('APP_SECRET') || '';
    if (requiredSecret && data.secret !== requiredSecret) {
      return jsonOut({ ok: false, error: 'Unauthorized request.' });
    }

    var action = String(data.action || '').toLowerCase().trim();
    var email = String(data.email || data.contact || '').trim();
    if (!email || email.indexOf('@') < 1 || email.indexOf('.') < 3) {
      return jsonOut({ ok: false, error: 'Valid recipient email is required.' });
    }

    var company = String(data.company || 'Your Transit Line').trim();
    var phone = String(data.phone || 'Not provided').trim();
    var routeFrom = String(data.routeFrom || '').trim();
    var routeTo = String(data.routeTo || '').trim();
    var route = String(data.route || (routeFrom && routeTo ? (routeFrom + ' ⇄ ' + routeTo) : '—')).trim();
    var fleetCount = Number(data.fleetCount || 1);
    var workStart = String(data.workStart || '05:00').trim();
    var workEnd = String(data.workEnd || '21:00').trim();
    var reqId = String(data.id || ('req_' + Date.now())).trim();

    var details = {
      id: reqId,
      company: company,
      email: email,
      phone: phone,
      route: route,
      fleetCount: fleetCount,
      hours: workStart + ' – ' + workEnd,
    };

    if (action === 'submitted') {
      sendSubmittedEmail(details);
      sendOwnerAlertEmail(details);
      logToSheetIfConfigured('SUBMITTED', details);
      return jsonOut({ ok: true, action: 'submitted', to: email });
    }

    if (action === 'accepted') {
      sendDecisionEmail(details, true);
      logToSheetIfConfigured('CONFIRMED', details);
      return jsonOut({ ok: true, action: 'accepted', to: email });
    }

    if (action === 'declined') {
      sendDecisionEmail(details, false);
      logToSheetIfConfigured('DECLINED', details);
      return jsonOut({ ok: true, action: 'declined', to: email });
    }

    return jsonOut({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function sendSubmittedEmail(d) {
  var subject = BRAND_NAME + ' Request Received — Waiting for Confirmation (' + d.company + ')';
  var plainBody = [
    'Hello ' + d.company + ',',
    '',
    'We received your BusTracker fleet tracker request. Your application is currently WAITING FOR CONFIRMATION.',
    'Our operations team is reviewing your corridor details and will get back to you shortly.',
    '',
    'Request Summary:',
    '- Reference ID: ' + d.id,
    '- Operator: ' + d.company,
    '- Corridor: ' + d.route,
    '- Fleet Size: ' + d.fleetCount + (d.fleetCount === 1 ? ' bus' : ' buses'),
    '- Working Hours: ' + d.hours,
    '- Phone Number: ' + d.phone,
    '- Email: ' + d.email,
    '',
    'Thank you,',
    SENDER_NAME,
  ].join('\n');

  var htmlBody = buildEmailCard({
    badgeText: 'WAITING FOR CONFIRMATION',
    badgeBg: '#FEF3C7',
    badgeColor: '#92400E',
    heading: 'We received your tracker request',
    lead: 'Thank you for availing BusTracker for <strong>' + esc(d.company) + '</strong>. Your request is now queued for admin review and is currently <strong>waiting for confirmation</strong>. We\'ll get back to you shortly.',
    details: d,
    footerNote: 'You will receive another email as soon as your corridor request is confirmed or updated.',
  });

  MailApp.sendEmail({
    to: d.email,
    subject: subject,
    body: plainBody,
    htmlBody: htmlBody,
    name: SENDER_NAME,
  });
}

function sendDecisionEmail(d, isConfirmed) {
  var statusLabel = isConfirmed ? 'CONFIRMED' : 'DECLINED';
  var subject = isConfirmed
    ? 'Confirmed! Your ' + BRAND_NAME + ' Request is Approved — ' + d.company
    : 'Update on Your ' + BRAND_NAME + ' Request — ' + d.company;

  var headline = isConfirmed
    ? 'Confirmed — we\'ll get back to you shortly!'
    : 'Declined — we\'ll get back to you shortly.';

  var leadHtml = isConfirmed
    ? 'Great news! Your BusTracker fleet tracker request for <strong>' + esc(d.company) + '</strong> has been <strong>Confirmed</strong>. Our onboarding team will get back to you shortly via email or phone (<strong>' + esc(d.phone) + '</strong>) to set up your live map corridor and driver QR logins.'
    : 'Your BusTracker fleet tracker request for <strong>' + esc(d.company) + '</strong> has been <strong>Declined</strong> at this time. We\'ll get back to you shortly via email or phone (<strong>' + esc(d.phone) + '</strong>) if you would like to adjust your corridor details or reapply.';

  var plainBody = [
    'Hello ' + d.company + ',',
    '',
    'Status: ' + statusLabel,
    headline,
    '',
    (isConfirmed
      ? 'Your BusTracker fleet tracker request has been CONFIRMED. Our team will reach out to you shortly via email or phone (' + d.phone + ') for onboarding and driver QR setup.'
      : 'Your BusTracker fleet tracker request has been DECLINED at this time. We will get back to you shortly via email or phone (' + d.phone + ') regarding next steps or adjustments.'),
    '',
    'Request Details:',
    '- Reference ID: ' + d.id,
    '- Operator: ' + d.company,
    '- Corridor: ' + d.route,
    '- Fleet Size: ' + d.fleetCount + (d.fleetCount === 1 ? ' bus' : ' buses'),
    '- Working Hours: ' + d.hours,
    '- Phone Number: ' + d.phone,
    '- Email: ' + d.email,
    '',
    'Best regards,',
    SENDER_NAME,
  ].join('\n');

  var htmlBody = buildEmailCard({
    badgeText: statusLabel,
    badgeBg: isConfirmed ? '#DCFCE7' : '#FEE2E2',
    badgeColor: isConfirmed ? '#14532D' : '#991B1B',
    heading: headline,
    lead: leadHtml,
    details: d,
    footerNote: isConfirmed
      ? 'Keep your phone line and inbox open — our team will coordinate your fleet onboarding shortly.'
      : 'Reply directly to this email if you have questions or want to update your route submission.',
  });

  MailApp.sendEmail({
    to: d.email,
    subject: subject,
    body: plainBody,
    htmlBody: htmlBody,
    name: SENDER_NAME,
  });
}

function sendOwnerAlertEmail(d) {
  if (OWNER_NOTIFY_EMAIL === null) return;
  try {
    var ownerEmail = OWNER_NOTIFY_EMAIL || Session.getActiveUser().getEmail() || '';
    if (!ownerEmail || ownerEmail.toLowerCase() === d.email.toLowerCase()) return;
    MailApp.sendEmail({
      to: ownerEmail,
      subject: '[New Tracker Request] ' + d.company + ' (' + d.fleetCount + ' buses)',
      body: [
        'A new operator availed BusTracker on home.html (Waiting for Confirmation):',
        '',
        'Operator: ' + d.company,
        'Corridor: ' + d.route,
        'Fleet Size: ' + d.fleetCount,
        'Working Hours: ' + d.hours,
        'Phone: ' + d.phone,
        'Email: ' + d.email,
        'Reference ID: ' + d.id,
        '',
        'Open Dashboard to Accept or Decline: https://bustracker-ade78.web.app/dashboard',
      ].join('\n'),
      name: SENDER_NAME,
    });
  } catch (e) {
  }
}

function buildEmailCard(opts) {
  var d = opts.details;
  var busLabel = d.fleetCount + (d.fleetCount === 1 ? ' Bus' : ' Buses');
  return ''
    + '<div style="margin:0;padding:28px 16px;background:#EEF2F6;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;color:#0F1F38;">'
    + '  <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #D8E1EC;border-radius:12px;overflow:hidden;">'
    + '    <div style="padding:20px 24px;background:#0F1F38;color:#FFFFFF;display:flex;justify-content:space-between;align-items:center;">'
    + '      <div style="font-size:18px;font-weight:800;letter-spacing:-0.02em;">BusTracker<sup style="font-size:10px;">&reg;</sup></div>'
    + '      <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#93C5FD;">Fleet Operations</div>'
    + '    </div>'
    + '    <div style="padding:24px;">'
    + '      <span style="display:inline-block;padding:5px 11px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:0.06em;background:' + opts.badgeBg + ';color:' + opts.badgeColor + ';">' + esc(opts.badgeText) + '</span>'
    + '      <h1 style="margin:14px 0 10px;font-size:21px;line-height:1.3;color:#0F1F38;">' + esc(opts.heading) + '</h1>'
    + '      <p style="margin:0 0 20px;font-size:14.5px;line-height:1.6;color:#3B4E6B;">' + opts.lead + '</p>'
    + '      <table style="width:100%;border-collapse:collapse;background:#F7F9FC;border:1px solid #E2E8F0;border-radius:8px;font-size:13.5px;">'
    + rowHtml('Operator', d.company)
    + rowHtml('Corridor', d.route)
    + rowHtml('Fleet Size', busLabel)
    + rowHtml('Working Hours', d.hours)
    + rowHtml('Phone Number', d.phone)
    + rowHtml('Email', d.email)
    + rowHtml('Reference ID', d.id, true)
    + '      </table>'
    + '      <p style="margin:18px 0 0;font-size:12.5px;line-height:1.5;color:#526580;">' + esc(opts.footerNote) + '</p>'
    + '    </div>'
    + '    <div style="padding:14px 24px;background:#F7F9FC;border-top:1px solid #E2E8F0;font-size:11.5px;color:#64748B;">'
    + '      &copy; 2026 BusTracker&reg; &middot; Automated Fleet Onboarding Notification'
    + '    </div>'
    + '  </div>'
    + '</div>';
}

function rowHtml(label, value, isLast) {
  var border = isLast ? '' : 'border-bottom:1px solid #E2E8F0;';
  return '<tr>'
    + '<td style="padding:9px 14px;' + border + 'color:#526580;font-weight:600;width:36%;">' + esc(label) + '</td>'
    + '<td style="padding:9px 14px;' + border + 'color:#0F1F38;font-weight:700;">' + esc(value) + '</td>'
    + '</tr>';
}

function logToSheetIfConfigured(status, d) {
  try {
    var sheetId = PropertiesService.getScriptProperties().getProperty('LOG_SHEET_ID');
    if (!sheetId) return;
    var sheet = SpreadsheetApp.openById(sheetId).getSheets()[0];
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(['Timestamp', 'Status', 'Ref ID', 'Company', 'Corridor', 'Buses', 'Hours', 'Phone', 'Email']);
    }
    sheet.appendRow([new Date(), status, d.id, d.company, d.route, d.fleetCount, d.hours, d.phone, d.email]);
  } catch (e) {}
}

function esc(val) {
  return String(val == null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
