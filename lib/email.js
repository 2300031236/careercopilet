// Transactional email through Resend's HTTP API. No SDK is needed.
// Without RESEND_API_KEY, local development can show OTP codes on screen.

import './env.js';

export class EmailError extends Error {
  constructor(message, status = 502, code = 'EMAIL_ERROR') {
    super(message);
    this.name = 'EmailError';
    this.status = status;
    this.code = code;
  }
}

const INTERVIEW_TYPE_LABELS = {
  mixed: 'Mixed interview',
  behavioral: 'Behavioral interview',
  technical: 'Technical / role skills',
  case: 'Case / problem-solving'
};
const LEVEL_LABELS = { internship: 'Internship', entry: 'Entry-level', experienced: 'Experienced' };

function apiKey() {
  return String(process.env.RESEND_API_KEY || '').trim();
}

export function getEmailConfig() {
  const configured = Boolean(apiKey());
  const devMode = !configured && process.env.EMAIL_DEV_MODE !== '0' && process.env.NODE_ENV !== 'production';
  return {
    configured,
    provider: 'resend',
    devMode,
    from: configured ? (process.env.EMAIL_FROM || '').trim() || 'CareerCompass <onboarding@resend.dev>' : null
  };
}

export function emailNotConfiguredMessage() {
  return 'The email service is not set up yet. Add RESEND_API_KEY to .env, then restart the server.';
}

export async function sendEmail({ to, subject, html, text }) {
  if (!apiKey()) throw new EmailError(emailNotConfiguredMessage(), 503, 'EMAIL_NOT_CONFIGURED');
  const url = process.env.RESEND_API_URL || 'https://api.resend.com/emails';
  const from = (process.env.EMAIL_FROM || '').trim() || 'CareerCompass <onboarding@resend.dev>';
  const payload = { from, to: [to], subject, html };
  if (text) payload.text = text;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey()}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000)
    });
  } catch (error) {
    const reason = error?.name === 'TimeoutError'
      ? 'The email service took too long to respond.'
      : 'The email service could not be reached. Check your internet connection.';
    throw new EmailError(reason, 502, 'EMAIL_ERROR');
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.message || data?.error || '';
    console.warn(`[email] Resend error ${response.status}: ${String(detail).slice(0, 300)}`);
    if (response.status === 401 || response.status === 403) {
      throw new EmailError('The email service rejected the request. Check RESEND_API_KEY and EMAIL_FROM.', 502, 'EMAIL_ERROR');
    }
    if (response.status === 429) {
      throw new EmailError('The email service is busy. Wait a moment and try again.', 429, 'EMAIL_ERROR');
    }
    throw new EmailError(`The email service returned an error (${response.status}). Try again in a moment.`, 502, 'EMAIL_ERROR');
  }
  return { id: data?.id || null, provider: 'resend' };
}

/* ---------- OTP email ---------- */

const OTP_MESSAGES = {
  signup: 'Confirm your email to finish creating your CareerCompass account.',
  login: 'Use this code to sign in to your CareerCompass account.',
  reset: 'Use this code to reset your CareerCompass password.'
};

export function buildOtpEmail({ code, purpose }) {
  const message = OTP_MESSAGES[purpose] || 'Use this code to verify your email.';
  const subject = 'Your CareerCompass verification code';
  const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:0;background:#f5f1e8;font-family:Arial,Helvetica,sans-serif;color:#1e1b3a;">
  <div style="max-width:520px;margin:0 auto;padding:28px 16px;">
    <div style="background:#4f46e5;color:#ffffff;padding:18px 22px;border-radius:18px 18px 0 0;">
      <span style="font-size:13px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#a3e635;">CareerCompass</span>
    </div>
    <div style="background:#fffdf9;padding:26px 22px;border:1px solid #e5ded2;border-top:0;border-radius:0 0 18px 18px;">
      <h1 style="margin:0 0 10px;font-size:24px;line-height:1.25;font-weight:700;">Your verification code</h1>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.65;color:#52645e;">${escapeHtml(message)}</p>
      <div style="margin:0 0 18px;padding:16px;border-radius:14px;background:#fff1e7;border:1px solid #f3d2bf;text-align:center;">
        <span style="font-size:32px;letter-spacing:8px;font-weight:700;color:#1e1b3a;font-family:Consolas,Monaco,monospace;">${escapeHtml(code)}</span>
      </div>
      <p style="margin:0 0 8px;font-size:13px;line-height:1.65;color:#52645e;">This code expires in 10 minutes. Do not share it with anyone.</p>
      <p style="margin:0;font-size:13px;line-height:1.65;color:#52645e;">If you did not request this code, you can ignore this email.</p>
    </div>
    <p style="margin:14px 4px 0;font-size:11px;line-height:1.6;color:#84918c;">CareerCompass · Student career studio</p>
  </div>
</body></html>`;
  const text = `CareerCompass verification code: ${code}\n\n${message}\n\nThis code expires in 10 minutes. Do not share it with anyone. If you did not request it, ignore this email.`;
  return { subject, html, text };
}

export async function sendOtpEmail({ to, code, purpose }) {
  const message = buildOtpEmail({ code, purpose });
  return sendEmail({ to, ...message });
}

/* ---------- Interview report email ---------- */

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function scoreText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '–';
  return String(Math.round(number * 10) / 10);
}

function listHtml(items) {
  const clean = (Array.isArray(items) ? items : []).map((item) => String(item ?? '').trim()).filter(Boolean);
  if (!clean.length) return '';
  return `<ul style="margin:0;padding-left:20px;color:#1e1b3a;font-size:14px;line-height:1.65;">${clean.map((item) => `<li style="margin:0 0 6px;">${escapeHtml(item)}</li>`).join('')}</ul>`;
}

function listText(items) {
  return (Array.isArray(items) ? items : []).map((item) => String(item ?? '').trim()).filter(Boolean).map((item) => `- ${item}`).join('\n');
}

function reportTypeLabel(setup) {
  return INTERVIEW_TYPE_LABELS[setup?.interviewType] || 'Mock interview';
}

function levelLabel(setup) {
  return LEVEL_LABELS[setup?.level] || 'Entry-level';
}

export function buildInterviewReportEmail({ userName, setup, report, turns }) {
  const role = setup?.role || 'Interview';
  const rating = report?.rating || 'Interview complete';
  const overall = Number(report?.overallScore) || 0;
  const headline = report?.headline || 'Your interview report is ready.';
  const dimensions = [
    ['Relevance', report?.dimensions?.relevance],
    ['Structure', report?.dimensions?.structure],
    ['Depth', report?.dimensions?.depth],
    ['Communication', report?.dimensions?.communication]
  ];
  const questionScores = Array.isArray(report?.questionScores) ? report.questionScores : [];
  const transcriptTurns = Array.isArray(turns) ? turns : [];

  const dimensionHtml = dimensions.map(([label, value]) => {
    const score = Math.max(0, Math.min(10, Number(value) || 0));
    return `<tr>
      <td style="padding:5px 0;font-size:13px;color:#52645e;width:34%;">${escapeHtml(label)}</td>
      <td style="padding:5px 8px;width:50%;"><div style="height:8px;background:#ece5d9;border-radius:99px;overflow:hidden;"><div style="width:${Math.round(score * 10)}%;height:8px;background:#2a6b5c;border-radius:99px;"></div></div></td>
      <td style="padding:5px 0;font-size:13px;font-weight:700;color:#1e1b3a;text-align:right;">${scoreText(value)}/10</td>
    </tr>`;
  }).join('');

  const questionScoresHtml = questionScores.length
    ? questionScores.map((item, index) => `<tr>
        <td style="padding:6px 0;font-size:13px;color:#1e1b3a;vertical-align:top;">Q${Number(item?.questionNumber) || index + 1}. ${escapeHtml(item?.question || '')}</td>
        <td style="padding:6px 0 6px 10px;font-size:13px;font-weight:700;color:#a14a23;white-space:nowrap;text-align:right;vertical-align:top;">${scoreText(item?.score)}/10</td>
      </tr>`).join('')
    : '';

  const turnsHtml = transcriptTurns.map((turn, index) => {
    const ev = turn?.evaluation || {};
    const worked = listHtml(ev.whatWorked);
    const improve = listHtml(ev.whatToImprove);
    return `<div style="margin:0 0 16px;padding:16px;border:1px solid #e5ded2;border-radius:14px;background:#fbf8f2;">
      <p style="margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#84918c;">Question ${index + 1} · ${scoreText(ev.overall)}/10</p>
      <p style="margin:0 0 10px;font-size:15px;font-weight:700;line-height:1.5;color:#1e1b3a;">${escapeHtml(turn?.question?.text || '')}</p>
      <div style="margin:0 0 12px;padding:10px 12px;border-radius:10px;background:#f1ebe0;font-size:13px;line-height:1.65;color:#52645e;"><strong style="display:block;margin-bottom:3px;font-size:11px;color:#84918c;text-transform:uppercase;letter-spacing:.06em;">Your answer</strong>${escapeHtml(turn?.answer || '').replace(/\n/g, '<br>')}</div>
      <table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 10px;">
        <tr>
          <td style="font-size:12px;color:#52645e;padding:0 6px 0 0;">Relevance <strong style="color:#1e1b3a;">${scoreText(ev.relevance)}</strong></td>
          <td style="font-size:12px;color:#52645e;padding:0 6px;">Structure <strong style="color:#1e1b3a;">${scoreText(ev.structure)}</strong></td>
          <td style="font-size:12px;color:#52645e;padding:0 6px;">Depth <strong style="color:#1e1b3a;">${scoreText(ev.depth)}</strong></td>
          <td style="font-size:12px;color:#52645e;padding:0;">Communication <strong style="color:#1e1b3a;">${scoreText(ev.communication)}</strong></td>
        </tr>
      </table>
      ${worked ? `<p style="margin:10px 0 4px;font-size:12px;font-weight:700;color:#2a6b5c;text-transform:uppercase;letter-spacing:.06em;">What worked</p>${worked}` : ''}
      ${improve ? `<p style="margin:10px 0 4px;font-size:12px;font-weight:700;color:#a14a23;text-transform:uppercase;letter-spacing:.06em;">To improve</p>${improve}` : ''}
      ${ev.coachingTip ? `<p style="margin:10px 0 0;font-size:13px;line-height:1.65;color:#52645e;"><strong style="color:#1e1b3a;">Coach tip:</strong> ${escapeHtml(ev.coachingTip)}</p>` : ''}
      ${ev.sampleStrongerAnswer ? `<div style="margin:10px 0 0;padding:10px 12px;border-left:3px solid #ff6b6b;background:#fff4f4;font-size:13px;line-height:1.65;color:#4b4a6a;"><strong style="display:block;margin-bottom:3px;color:#1e1b3a;">Stronger example answer</strong>${escapeHtml(ev.sampleStrongerAnswer)}</div>` : ''}
    </div>`;
  }).join('');

  const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:0;background:#f5f1e8;font-family:Arial,Helvetica,sans-serif;color:#1e1b3a;">
  <div style="max-width:660px;margin:0 auto;padding:26px 14px;">
    <div style="background:#4f46e5;color:#ffffff;padding:22px 24px;border-radius:20px 20px 0 0;">
      <span style="font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#a3e635;">CareerCompass · Interview report</span>
      <h1 style="margin:10px 0 6px;font-size:27px;line-height:1.2;font-weight:700;">${escapeHtml(role)} mock interview</h1>
      <p style="margin:0;font-size:13px;line-height:1.6;color:rgba(247,243,233,.75);">${escapeHtml(reportTypeLabel(setup))} · ${escapeHtml(levelLabel(setup))}${setup?.company ? ` · ${escapeHtml(setup.company)}` : ''}</p>
    </div>
    <div style="background:#fffdf9;padding:24px;border:1px solid #e5ded2;border-top:0;border-radius:0 0 20px 20px;">
      ${userName ? `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#52645e;">Hi ${escapeHtml(userName)},</p>` : ''}
      <div style="display:block;padding:16px 18px;border-radius:16px;background:#fff7f0;border:1px solid #f2d5c3;margin:0 0 18px;">
        <p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#d95f31;">Overall result</p>
        <p style="margin:0 0 4px;font-size:32px;line-height:1.1;font-weight:700;color:#1e1b3a;">${overall} / 100 <span style="font-size:15px;font-weight:600;color:#52645e;">· ${escapeHtml(rating)}</span></p>
        <p style="margin:6px 0 0;font-size:14px;font-weight:700;color:#1e1b3a;">${escapeHtml(headline)}</p>
        <p style="margin:8px 0 0;font-size:14px;line-height:1.7;color:#52645e;">${escapeHtml(report?.summary || '')}</p>
      </div>

      <h2 style="margin:0 0 10px;font-size:19px;line-height:1.3;color:#1e1b3a;">Skill breakdown</h2>
      <table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 20px;">${dimensionHtml}</table>

      ${questionScoresHtml ? `<h2 style="margin:0 0 8px;font-size:19px;line-height:1.3;color:#1e1b3a;">Question scores</h2>
      <table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 20px;">${questionScoresHtml}</table>` : ''}

      <div style="margin:0 0 12px;padding:15px 16px;border-radius:14px;background:#f2f8f3;border:1px solid #cfe3d6;">
        <h2 style="margin:0 0 8px;font-size:17px;line-height:1.3;color:#1f4b40;">What you did well</h2>
        ${listHtml(report?.strengths) || '<p style="margin:0;font-size:13px;color:#52645e;">Keep building specific examples for each answer.</p>'}
      </div>
      <div style="margin:0 0 12px;padding:15px 16px;border-radius:14px;background:#fff6ef;border:1px solid #f1d9c8;">
        <h2 style="margin:0 0 8px;font-size:17px;line-height:1.3;color:#91411e;">What to improve</h2>
        ${listHtml(report?.improvements) || '<p style="margin:0;font-size:13px;color:#52645e;">Keep practicing to make your answers sharper.</p>'}
      </div>
      ${Array.isArray(report?.nextSteps) && report.nextSteps.length ? `<div style="margin:0 0 20px;padding:15px 16px;border-radius:14px;background:#f3effb;border:1px solid #ddd2f2;">
        <h2 style="margin:0 0 8px;font-size:17px;line-height:1.3;color:#523e84;">Your practice plan</h2>
        <ol style="margin:0;padding-left:20px;color:#1e1b3a;font-size:14px;line-height:1.65;">${report.nextSteps.map((item) => `<li style="margin:0 0 6px;">${escapeHtml(item)}</li>`).join('')}</ol>
      </div>` : ''}

      ${turnsHtml ? `<h2 style="margin:4px 0 12px;font-size:19px;line-height:1.3;color:#1e1b3a;">Question-by-question feedback</h2>${turnsHtml}` : ''}

      <p style="margin:8px 0 0;font-size:12px;line-height:1.65;color:#84918c;">This report was generated from your practice interview in CareerCompass. Scores are coaching estimates based on the rubric shown in the app.</p>
    </div>
    <p style="margin:14px 4px 0;font-size:11px;line-height:1.6;color:#84918c;">CareerCompass · Student career studio</p>
  </div>
</body></html>`;

  const textLines = [
    `CareerCompass interview report: ${role} mock interview`,
    `${reportTypeLabel(setup)} | ${levelLabel(setup)}${setup?.company ? ` | ${setup.company}` : ''}`,
    '',
    userName ? `Hi ${userName},` : '',
    '',
    `Overall: ${overall}/100 (${rating})`,
    headline,
    report?.summary || '',
    '',
    'Skill breakdown (out of 10):',
    ...dimensions.map(([label, value]) => `- ${label}: ${scoreText(value)}/10`),
    '',
    ...(questionScores.length ? ['Question scores:', ...questionScores.map((item, index) => `- Q${Number(item?.questionNumber) || index + 1}: ${scoreText(item?.score)}/10 — ${item?.question || ''}`), ''] : []),
    'What you did well:',
    listText(report?.strengths) || '- Keep building specific examples.',
    '',
    'What to improve:',
    listText(report?.improvements) || '- Keep practicing.',
    '',
    ...(Array.isArray(report?.nextSteps) && report.nextSteps.length ? ['Your practice plan:', report.nextSteps.map((item, i) => `${i + 1}. ${item}`).join('\n'), ''] : []),
    ...(transcriptTurns.length ? ['Question-by-question feedback:', ...transcriptTurns.flatMap((turn, index) => {
      const ev = turn?.evaluation || {};
      return [
        '',
        `Q${index + 1}: ${turn?.question?.text || ''}`,
        `Your answer: ${turn?.answer || ''}`,
        `Scores: relevance ${scoreText(ev.relevance)}/10, structure ${scoreText(ev.structure)}/10, depth ${scoreText(ev.depth)}/10, communication ${scoreText(ev.communication)}/10, overall ${scoreText(ev.overall)}/10`,
        ...(Array.isArray(ev.whatWorked) && ev.whatWorked.length ? ['What worked:', ...ev.whatWorked.map((item) => `- ${item}`)] : []),
        ...(Array.isArray(ev.whatToImprove) && ev.whatToImprove.length ? ['To improve:', ...ev.whatToImprove.map((item) => `- ${item}`)] : []),
        ...(ev.coachingTip ? [`Coach tip: ${ev.coachingTip}`] : []),
        ...(ev.sampleStrongerAnswer ? [`Stronger example answer: ${ev.sampleStrongerAnswer}`] : [])
      ];
    })] : []),
    '',
    'Scores are coaching estimates based on the CareerCompass rubric.'
  ];
  const subject = `Your ${role} interview report — ${overall}/100`;
  const text = textLines.filter((line) => line !== null && line !== undefined).join('\n').replace(/\n{3,}/g, '\n\n');
  return { subject, html, text };
}

export async function sendInterviewReportEmail({ to, userName, setup, report, turns }) {
  const message = buildInterviewReportEmail({ userName, setup, report, turns });
  return sendEmail({ to, ...message });
}
