# ResumeForge

ResumeForge is an AI-powered resume optimizer that rewrites your CV to match a specific job description without ever fabricating your experience. It runs in the browser, parses your resume on the client, streams the AI output in real time, and scores how well the result aligns with the job's ATS keywords — all before you copy or download a single word.

---

## Why this exists

Most job seekers send the same resume to every role and wonder why they never hear back. The problem is not always their experience — it is how it is written. ATS systems rank resumes by keyword density and formatting compliance before a human ever reads them. ResumeForge closes that gap by taking what you have already done and presenting it in the language the job is asking for, without inventing skills or roles you do not have.

This tool was built for individual job seekers who want a fast, honest, privacy-respecting way to tailor their resume without paying for a subscription service or sharing their career history with a third-party platform.

---

## What it does

You paste a job description, upload your resume as a PDF or DOCX, and click generate. The app extracts the text from your file entirely in the browser, sends it to Claude (Anthropic's AI model) via your own API key, and streams the rewritten resume back token by token so you can watch it build. Once done, it shows you a side-by-side comparison of your original and the optimized version, an ATS keyword match score, a diff view that highlights genuinely new content, and an optional career gap analysis that tells you bluntly what skills you are missing and what to do about it. You can copy the result or download it as a formatted DOCX file.

---

## Architecture overview

The project is a single-page React application backed by a small Express proxy server. The architecture is intentionally minimal.

The frontend (React 19, Vite 6) handles all file parsing. PDF extraction runs through pdfjs-dist and DOCX extraction runs through Mammoth, both loaded as lazy chunks so the initial bundle stays lean. There is no file upload to the server. The only data that leaves the browser is the extracted plain text, the job description, and your API key — and only to your own Express instance running locally.

The Express server (server.js) has two responsibilities. It proxies POST requests to Anthropic's API and streams the SSE response back to the client, and it keeps the system prompt server-side so it cannot be inspected or manipulated from the browser. It does not write files, maintain sessions, or log any user data.

Keyword scoring is done entirely in JavaScript on the client. The app runs TF-IDF-style frequency analysis with bigram detection and a lightweight suffix stemmer to find the most important terms in the job description, then checks which of those appear in the optimized resume. The result is a percentage score and two tag clouds showing matched and missing keywords.

The diff view uses a 4-gram sliding window to compare the original and generated text line by line. A line is highlighted only when none of its four-word sequences appear in the original, which means section headers, company names, and dates are never flagged — only genuinely new phrasing is.

---

## Getting started

You will need Node 18 or later and an Anthropic API key from console.anthropic.com.

```bash
git clone https://github.com/Rinoza-Jiffry/ResumeForge.git
cd ResumeForge
npm install
npm run dev
```

Open `http://localhost:5173` in your browser. Click "Set API Key" in the header, enter your Anthropic key (it is stored in your browser's local storage and never sent to any server other than Anthropic), paste a job description, upload your resume, and click generate.

For a production build:

```bash
npm run build
npm start
```

The Express server will serve the compiled frontend from the `dist` folder on port 8001.

---

## Project structure

```
ResumeForge/
  src/
    App.jsx        Main application — UI, file parsing, streaming, scoring, diff
    main.jsx       React entry point
    index.css      All styles
  server.js        Express proxy — Anthropic SSE forwarding, system prompt
  index.html       Vite entry HTML
  vite.config.js   Build config with manual chunk splitting
```

---

## Privacy

Your resume text and job description are sent only to Anthropic's API using the key you provide. The Express server is a passthrough — it does not store, log, or inspect the content of your requests. File parsing happens entirely in the browser. No account is required and no data is retained anywhere after your session ends.

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite 6 |
| Backend | Node.js, Express 4 |
| AI | Anthropic Claude (claude-sonnet-4-6) via streaming API |
| PDF parsing | pdfjs-dist 5 |
| DOCX parsing | Mammoth |
| DOCX export | docx 9 |

---

## License

MIT
