import { fileURLToPath } from 'node:url';

const logo = fileURLToPath(new URL('./smarttest.png', import.meta.url));
const logoId = 'logo@smarttest';

function individualEmail({ from, to, subject, title, instructions, code, resetUrl }) {
  const action = code
    ? `<p style="margin:24px 0;padding:16px;background:#edf3ff;color:#122a60;font:bold 30px monospace;letter-spacing:5px;text-align:center">${code}</p>`
    : `<p style="margin:24px 0"><a href="${resetUrl.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}" style="display:inline-block;background:#2158e5;color:#fff;padding:13px 20px;text-decoration:none;font-weight:bold">Reset password</a></p>`;
  const notice = "If you didn't request this email, you can ignore it.";
  return {
    from: { name: 'SmartTest', address: from },
    to,
    subject,
    text: ['SmartTest', title, instructions, code || resetUrl, notice].join('\n\n'),
    html: `<!doctype html>
      <html lang="en"><body style="margin:0;padding:24px 12px;background:#f5f7fc;font:16px/1.5 Arial,sans-serif;color:#162647">
        <div style="max-width:480px;margin:auto;background:#fff;border-top:4px solid #2158e5;padding:24px">
          <div style="font-size:23px;font-weight:bold;color:#122a60">
            <img src="cid:${logoId}" width="42" height="42" alt="" style="vertical-align:middle;margin-right:8px">Smart<span style="color:#2158e5">Test</span>
          </div>
          <h1 style="font-size:21px;margin:24px 0 8px">${title}</h1>
          <p style="margin:0">${instructions}</p>
          ${action}
          <p style="font-size:13px;color:#51637f;border-top:1px solid #dfe6f2;padding-top:16px;margin:0">${notice}</p>
        </div>
      </body></html>`,
    attachments: [
      {
        filename: 'smarttest.png',
        path: logo,
        cid: logoId,
        contentType: 'image/png',
        contentDisposition: 'inline',
      },
    ],
  };
}

export function individualCodeEmail({ from, to, code, registration, minutes }) {
  return individualEmail({
    from,
    to,
    code,
    subject: registration ? 'Your SmartTest verification code' : 'Your SmartTest sign-in code',
    title: registration ? 'Verify your email address' : 'Sign in to SmartTest',
    instructions: `Enter this code to ${registration ? 'verify your email address' : 'sign in'}. It expires in ${minutes} minutes. Do not share it with anyone.`,
  });
}

export function individualResetEmail({ from, to, resetUrl, minutes }) {
  return individualEmail({
    from,
    to,
    resetUrl,
    subject: 'Reset your SmartTest password',
    title: 'Reset your password',
    instructions: `Use the link below to reset your SmartTest password within ${minutes} minutes.`,
  });
}
