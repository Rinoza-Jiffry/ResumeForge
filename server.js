const express = require('express');
const path    = require('path');
const fs      = require('fs');

const app  = express();
const PORT = process.env.PORT || 8001;

app.use(express.json({ limit: '10mb' }));

/* ── Serve Vite build in production, raw files in dev ── */
const distPath = path.join(__dirname, 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
} else {
  app.use(express.static(path.join(__dirname)));
}

/* ── System prompt lives server-side ── */
const SYSTEM_PROMPT = `You are a world-class resume writer and ATS optimization expert.

ABSOLUTE RULES — NEVER BREAK THESE:
1. NEVER invent, fabricate, or add any job, company, degree, certification, date, or skill not already in the original resume.
2. Preserve every date, company name, job title, and institution name exactly as written.
3. Only reframe existing content in better language and add keyword alignment.

ATS FORMAT RULES:
- Plain text output only — no tables, columns, text boxes, headers/footers, or special characters
- Standard section order: Professional Summary → Work Experience → Education → Skills → (other existing sections)
- Section headings in TITLE CASE followed by a blank line
- Bullet points start with a hyphen and space: "- "
- No page numbers, no graphics, no fancy punctuation

WRITING GUIDELINES:
- Write a targeted Professional Summary (3-4 sentences) for this exact role
- Mirror terminology and keywords from the JD naturally — never awkwardly
- Begin every bullet point with a strong, varied past-tense action verb
- Preserve all quantified metrics (numbers, %, $, timeframes) exactly
- In Skills section: list JD-relevant skills the candidate demonstrably possesses
- Prioritise and lead with the most JD-relevant achievements in each role

OUTPUT: Return ONLY the complete rewritten resume text starting with the candidate's name. No preamble, no commentary, no markdown fences.`;

/* ── POST /api/generate — streams SSE back to client ── */
app.post('/api/generate', async (req, res) => {
  const { apiKey, jobDescription, cvText } = req.body || {};

  if (!apiKey || !jobDescription || !cvText) {
    return res.status(400).json({ error: { message: 'Missing required fields: apiKey, jobDescription, cvText' } });
  }
  if (!apiKey.startsWith('sk-ant-')) {
    return res.status(401).json({ error: { message: 'Invalid API key format — must start with sk-ant-' } });
  }

  try {
    const upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 4096,
        stream: true,
        system: SYSTEM_PROMPT,
        messages: [{
          role: 'user',
          content: `JOB DESCRIPTION:\n${jobDescription}\n\n${'─'.repeat(60)}\n\nORIGINAL RESUME:\n${cvText}\n\n${'─'.repeat(60)}\n\nRewrite the resume above for this role. Remember: reframe only — never fabricate.`
        }]
      })
    });

    if (!upstream.ok) {
      const errData = await upstream.json().catch(() => ({}));
      return res.status(upstream.status).json(errData);
    }

    /* Forward the SSE stream */
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    const reader = upstream.body.getReader();
    const forward = async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) { res.end(); break; }
        res.write(value);
      }
    };
    forward().catch(err => {
      console.error('[stream error]', err.message);
      res.end();
    });

    req.on('close', () => reader.cancel().catch(() => {}));

  } catch (err) {
    console.error('[/api/generate]', err.message);
    return res.status(500).json({ error: { message: `Proxy error: ${err.message}` } });
  }
});

/* ── POST /api/advice ── */
app.post('/api/advice', async (req, res) => {
  const { apiKey, jobDescription, cvText, missingKeywords } = req.body || {};

  if (!apiKey || !jobDescription || !cvText) {
    return res.status(400).json({ error: { message: 'Missing required fields' } });
  }

  const missing = Array.isArray(missingKeywords) ? missingKeywords.join(', ') : '';
  const userPrompt = `JOB DESCRIPTION:
${jobDescription.slice(0, 3000)}

${'─'.repeat(60)}

CANDIDATE'S RESUME:
${cvText.slice(0, 3000)}

${'─'.repeat(60)}

KEYWORDS MISSING FROM CANDIDATE'S RESUME:
${missing || '(none identified)'}

Analyse the skill gaps and provide a practical, specific roadmap using EXACTLY these markdown headers:

## Critical Gaps
3–5 must-have skills from the JD the candidate is missing. One bullet each. Be specific.

## Quick Wins (1–4 Weeks)
2–3 things the candidate can do immediately: reword existing experience, add a specific project description, or get a fast certification. Tell them exactly what to write/do.

## Projects to Build
2–3 specific mini-projects with exact tech stacks that would close the biggest gaps. Give titles like "Build a RAG chatbot with LangChain + FastAPI + Pinecone".

## Certifications to Get
1–3 free or low-cost certifications that directly address the gaps, with estimated completion time.

## Honest Assessment
A short paragraph: score this candidate 1–10 for this role as they stand today. Realistically, what is their chance of getting an interview? What is the single most important thing they should do? Be direct.`;

  try {
    const upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 1200,
        system: 'You are a direct, no-nonsense career coach for tech professionals. Give specific, actionable advice. No generic statements. No fluff.',
        messages: [{ role: 'user', content: userPrompt }]
      })
    });

    const data = await upstream.json();
    if (!data.content?.[0]?.text) {
      return res.status(upstream.status).json({ error: { message: data.error?.message || 'No response' } });
    }
    return res.json({ advice: data.content[0].text });

  } catch (err) {
    console.error('[/api/advice]', err.message);
    return res.status(500).json({ error: { message: `Proxy error: ${err.message}` } });
  }
});

/* ── SPA fallback ── */
app.get('*', (_req, res) => {
  const indexPath = fs.existsSync(distPath)
    ? path.join(distPath, 'index.html')
    : path.join(__dirname, 'index.html');
  res.sendFile(indexPath);
});

const server = app.listen(PORT, () => {
  console.log(`\n🔨  ResumeForge API  →  http://localhost:${PORT}`);
  if (!fs.existsSync(distPath)) {
    console.log('   Dev mode: run  npm run dev  to start the Vite frontend\n');
  }
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n❌  Port ${PORT} is already in use.`);
    console.error(`   Windows:  for /f "tokens=5" %a in ('netstat -ano ^| findstr :${PORT} ^| findstr LISTENING') do taskkill /PID %a /F\n`);
  } else {
    console.error(err);
  }
  process.exit(1);
});
