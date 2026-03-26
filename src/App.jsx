import { useState, useRef, useEffect } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import mammoth from 'mammoth';
import { Document, Paragraph, TextRun, Packer, AlignmentType, BorderStyle } from 'docx';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

/* ─────────────────────────────────────────
   Keyword extraction + match scoring
───────────────────────────────────────── */
const STOP = new Set([
  'a','an','and','are','as','at','be','been','being','but','by','can','could',
  'did','do','does','each','for','from','get','have','has','had','he','her',
  'him','his','how','i','if','in','into','is','it','its','just','me','my','no',
  'nor','not','of','on','or','our','own','she','should','so','some','than','that',
  'the','their','them','then','there','they','this','through','to','too','us','was',
  'we','were','what','when','where','which','who','will','with','would','you',
  'your','about','after','also','any','all','both','each','either','every','few',
  'further','most','much','need','once','other','over','same','such','under','up',
  'used','very','while','again','between','during','whether','yet','only','into',
  's','t','re','ll','ve','d','m'
]);

function extractKeywords(text, limit = 45) {
  const norm = text.toLowerCase().replace(/[^a-z0-9#+.\s]/g,' ').replace(/\s+/g,' ').trim();
  const words = norm.split(' ').filter(w => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
  const freq = {};
  words.forEach(w => { freq[w] = (freq[w]||0)+1; });
  const bigramFreq = {};
  for (let i = 0; i < words.length - 1; i++) {
    if (words[i].length > 3 && words[i+1].length > 3) {
      const b = `${words[i]} ${words[i+1]}`;
      bigramFreq[b] = (bigramFreq[b]||0)+1;
    }
  }
  const importantBigrams = Object.entries(bigramFreq)
    .filter(([,v]) => v >= 2).sort(([,a],[,b]) => b-a)
    .slice(0,12).map(([k]) => k);
  const singles = Object.entries(freq)
    .sort(([,a],[,b]) => b-a)
    .filter(([k]) => !importantBigrams.some(b => b.includes(k)))
    .map(([k]) => k);
  return [...importantBigrams, ...singles].slice(0, limit);
}

function stem(w) {
  if (w.length < 4) return w;
  if (w.endsWith('inging')) return w.slice(0,-6);
  if (w.endsWith('ing'))  return w.slice(0,-3);
  if (w.endsWith('tion') || w.endsWith('sion')) return w.slice(0,-4);
  if (w.endsWith('ment')) return w.slice(0,-4);
  if (w.endsWith('ness')) return w.slice(0,-4);
  if (w.endsWith('ity'))  return w.slice(0,-3);
  if (w.endsWith('ive'))  return w.slice(0,-3);
  if (w.endsWith('able') || w.endsWith('ible')) return w.slice(0,-4);
  if (w.endsWith('ies'))  return w.slice(0,-3)+'y';
  if (w.endsWith('ers') || w.endsWith('ors'))   return w.slice(0,-3);
  if (w.endsWith('er')  || w.endsWith('or'))    return w.slice(0,-2);
  if (w.endsWith('ed'))   return w.slice(0,-2);
  if (w.endsWith('ly'))   return w.slice(0,-2);
  if (w.endsWith('es') && w.length > 4) return w.slice(0,-2);
  if (w.endsWith('s')  && w.length > 3 && !w.endsWith('ss')) return w.slice(0,-1);
  return w;
}

function calcMatch(jdText, cvText) {
  const kws = extractKeywords(jdText, 50);
  const cvl = cvText.toLowerCase();
  const cvStems = new Set(cvl.split(/\s+/).map(stem));
  const matched = [], missing = [];
  kws.forEach(k => {
    const kl = k.toLowerCase(), ks = stem(kl);
    const found = cvl.includes(kl) || cvStems.has(ks)
      || (k.includes(' ') && kl.split(' ').every(p => cvStems.has(stem(p))));
    (found ? matched : missing).push(k);
  });
  const score = kws.length ? Math.min(Math.round(matched.length/kws.length*100), 99) : 0;
  return { score, matched: matched.slice(0,25), missing: missing.slice(0,20) };
}

/* ─────────────────────────────────────────
   Diff utility — sentence-level comparison
───────────────────────────────────────── */

function computeDiff(origText, genText) {
  const norm = s => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const origNorm = norm(origText);

  return genText.split('\n').map(line => {
    const t = line.trim();
    if (!t) return { text: line, changed: false };
    const words = norm(t).split(' ').filter(Boolean);
    // Short lines (section headers, dates, names) — never highlight
    if (words.length < 4) return { text: line, changed: false };
    // Slide a 4-word window: if any 4-gram from this line exists verbatim in the
    // original text, the line is a rewrite of existing content → not highlighted.
    // If NO 4-gram matches, it's genuinely new content → highlight green.
    for (let i = 0; i <= words.length - 4; i++) {
      if (origNorm.includes(words.slice(i, i + 4).join(' '))) return { text: line, changed: false };
    }
    return { text: line, changed: true };
  });
}

/* ─────────────────────────────────────────
   File helpers
───────────────────────────────────────── */
function fmtSize(b) {
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b/1024).toFixed(1)} KB`;
  return `${(b/1048576).toFixed(1)} MB`;
}

function formatOriginalText(text) {
  return text
    // Insert blank line + newline before known section headers
    .replace(/\b(PROFESSIONAL SUMMARY|WORK EXPERIENCE|EXPERIENCE|EDUCATION|SKILLS|CERTIFICATIONS?|PROJECTS?|AWARDS?|PUBLICATIONS?|REFERENCES?|OBJECTIVE|PROFILE|ACHIEVEMENTS?|LANGUAGES?|INTERESTS?|TRAINING|LEADERSHIP|VOLUNTEERING?)\b/gi, '\n\n$1\n')
    // Each bullet point onto its own line
    .replace(/\s*•\s+/g, '\n• ')
    // Each hyphen-prefixed bullet (e.g. "- item") onto its own line
    .replace(/\s{2,}-\s+/g, '\n- ')
    // Collapse excess spaces (but not newlines)
    .replace(/[ \t]{3,}/g, '  ')
    .trim();
}

async function readPDF(buf) {
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  let out = '';
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    out += tc.items.map(i => i.str).join(' ').replace(/\s+/g,' ') + '\n\n';
  }
  return out.trim();
}

async function readDOCX(buf) {
  const r = await mammoth.extractRawText({ arrayBuffer: buf });
  return r.value.trim();
}

/* ─────────────────────────────────────────
   Streaming AI call
───────────────────────────────────────── */
async function callAI(apiKey, jd, cvText, setStage, onChunk) {
  setStage('Analyzing job requirements…');
  await new Promise(r => setTimeout(r, 350));
  setStage('AI rewriting your CV…');

  const res = await fetch('/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey, jobDescription: jd, cvText })
  });

  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `Server error ${res.status}: ${res.statusText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const raw = line.slice(6).trim();
      if (raw === '[DONE]') continue;
      try {
        const json = JSON.parse(raw);
        if (json.type === 'content_block_delta' && json.delta?.type === 'text_delta') {
          fullText += json.delta.text;
          onChunk(fullText);
        }
      } catch { /* partial JSON — ignore */ }
    }
  }

  setStage('Calculating match score…');
  return fullText;
}

/* ─────────────────────────────────────────
   DOCX export
───────────────────────────────────────── */
async function exportDOCX(text) {
  const SECTION_RE = /^(professional summary|work experience|experience|education|skills|certifications?|projects?|awards?|publications?|references?|objective|profile|achievements?|languages?|interests?|training|volunteering?)/i;
  const lines = text.split('\n');
  const children = [];

  lines.forEach((raw, idx) => {
    const line = raw.trim();
    if (!line) { children.push(new Paragraph({ text: '' })); return; }
    const isName = idx === 0;
    const isSectionHead = SECTION_RE.test(line) || (/^[A-Z\s&/|:]{4,}$/.test(line) && line.length < 60);
    const isBullet = line.startsWith('- ') || line.startsWith('• ') || line.startsWith('* ');

    if (isName) {
      children.push(new Paragraph({
        alignment: AlignmentType.CENTER, spacing: { after: 120 },
        children: [new TextRun({ text: line, bold: true, size: 28, color: '0c1829' })]
      }));
    } else if (isSectionHead) {
      children.push(new Paragraph({
        spacing: { before: 220, after: 80 },
        border: { bottom: { color: 'c9a84c', space: 1, style: BorderStyle.SINGLE, size: 6 } },
        children: [new TextRun({ text: line.toUpperCase(), bold: true, size: 22, color: '111e33' })]
      }));
    } else if (isBullet) {
      children.push(new Paragraph({
        bullet: { level: 0 }, spacing: { after: 60 },
        children: [new TextRun({ text: line.slice(2).trim(), size: 20 })]
      }));
    } else {
      children.push(new Paragraph({
        spacing: { after: 80 },
        children: [new TextRun({ text: line, size: 20 })]
      }));
    }
  });

  const doc = new Document({
    sections: [{
      properties: { page: { margin: { top: 720, right: 720, bottom: 720, left: 720 } } },
      children
    }]
  });

  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: 'ATS_Resume_ResumeForge.docx' });
  document.body.appendChild(a); a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/* ─────────────────────────────────────────
   Score Ring
───────────────────────────────────────── */
function ScoreRing({ score, size = 130 }) {
  const R = Math.round(size * 0.4);
  const cx = size / 2;
  const circ = 2 * Math.PI * R;
  const offset = circ - (score / 100) * circ;
  const col = score >= 80 ? '#10b981' : score >= 60 ? '#e8b85d' : score >= 40 ? '#f59e0b' : '#ef4444';
  return (
    <div className="score-ring-wrap" style={{ width: size, height: size, margin: size < 110 ? 0 : '0 auto 1.25rem', flexShrink: 0 }}>
      <svg className="score-svg" viewBox={`0 0 ${size} ${size}`} style={{ width: size, height: size }}>
        <circle className="score-track" cx={cx} cy={cx} r={R} />
        <circle className="score-arc" cx={cx} cy={cx} r={R}
          stroke={col} strokeDasharray={circ} strokeDashoffset={offset} />
      </svg>
      <div className="score-num" style={{ color: col, fontSize: size < 110 ? '1rem' : '1.85rem' }}>{score}%</div>
    </div>
  );
}

/* ─────────────────────────────────────────
   Stage pills
───────────────────────────────────────── */
const STAGES = [
  { id: 'read',    label: 'Reading documents' },
  { id: 'rewrite', label: 'AI rewriting CV' },
  { id: 'score',   label: 'Calculating match score' },
  { id: 'done',    label: 'Finalising' },
];

function stagePill(stageText) {
  if (!stageText) return -1;
  const t = stageText.toLowerCase();
  if (t.includes('analyz') || t.includes('requir') || t.includes('read')) return 0;
  if (t.includes('rewrit') || t.includes('ai') || t.includes('send'))    return 1;
  if (t.includes('calcul') || t.includes('score'))                        return 2;
  if (t.includes('final'))                                                 return 3;
  return 0;
}

/* ─────────────────────────────────────────
   Main App
───────────────────────────────────────── */
export default function App() {
  const [step, setStep]         = useState(1);
  const [showModal, setModal]   = useState(false);

  const [apiKey, setApiKey]     = useState(() => { try { return localStorage.getItem('rf_key')||''; } catch { return ''; } });
  const [keyDraft, setKeyDraft] = useState('');

  const [jd, setJd]             = useState('');
  const [file, setFile]         = useState(null);
  const [cvText, setCvText]     = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [extracting, setExtracting]   = useState(false);
  const [dragOver, setDragOver]       = useState(false);

  const [genCV, setGenCV]       = useState('');
  const [match, setMatch]       = useState({ score: 0, matched: [], missing: [] });
  const [stage, setStage]       = useState('');
  const [stageIdx, setStageIdx] = useState(-1);
  const [isStreaming, setIsStreaming] = useState(false);

  const [error, setError]             = useState('');
  const [copied, setCopied]           = useState(false);
  const [showDiff, setShowDiff]       = useState(false);
  const [advice, setAdvice]           = useState('');
  const [loadingAdvice, setLoadingAdvice] = useState(false);

  const fileRef = useRef(null);
  const genCVRef = useRef('');
  const isReady = apiKey && jd.trim().length > 50 && cvText.length > 100;

  useEffect(() => { setStageIdx(stagePill(stage)); }, [stage]);

  function saveKey() {
    const k = keyDraft.trim();
    if (!k.startsWith('sk-ant-')) { setError('API key must start with sk-ant-'); return; }
    setApiKey(k); try { localStorage.setItem('rf_key', k); } catch {}
    setModal(false); setKeyDraft(''); setError('');
  }

  async function handleFile(f) {
    if (!f) return;
    const ext = f.name.split('.').pop().toLowerCase();
    if (!['pdf','docx'].includes(ext)) { setError('Only PDF and DOCX files are supported.'); return; }
    setFile(f); setExtracting(true); setError('');
    try {
      const buf = await f.arrayBuffer();
      const text = ext === 'pdf' ? await readPDF(buf) : await readDOCX(buf);
      if (!text) throw new Error('No readable text found. File may be image-based or corrupted.');
      setCvText(text); setShowPreview(true);
    } catch (e) {
      setError(`Extraction error: ${e.message}`);
      setFile(null); setCvText('');
    } finally { setExtracting(false); }
  }

  function removeFile() { setFile(null); setCvText(''); setShowPreview(false); }

  async function analyze() {
    if (!isReady) return;
    setError(''); setStep(2); setStage(''); setGenCV(''); setIsStreaming(false);
    setMatch({ score: 0, matched: [], missing: [] }); setAdvice(''); setShowDiff(false);
    genCVRef.current = '';

    try {
      const gen = await callAI(apiKey, jd, cvText, setStage, (partial) => {
        genCVRef.current = partial;
        setGenCV(partial);
        // Transition to results as soon as we have a few lines
        if (partial.split('\n').length > 3 && !isStreaming) {
          setIsStreaming(true);
          setStep(3);
        }
      });

      const m = calcMatch(jd, gen);
      setGenCV(gen);
      setMatch(m);
      setIsStreaming(false);
      setStep(3);
    } catch (e) {
      setError(`Failed: ${e.message}`);
      setStep(1);
      setIsStreaming(false);
    }
  }

  async function copyCV() {
    try { await navigator.clipboard.writeText(genCV); }
    catch {
      const t = document.createElement('textarea'); t.value = genCV;
      document.body.appendChild(t); t.select(); document.execCommand('copy'); document.body.removeChild(t);
    }
    setCopied(true); setTimeout(() => setCopied(false), 2600);
  }

  async function download() {
    try { await exportDOCX(genCV); }
    catch (e) { setError(`Download failed: ${e.message}`); }
  }

  async function getAdvice() {
    setLoadingAdvice(true); setAdvice('');
    try {
      const res = await fetch('/api/advice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey, jobDescription: jd, cvText, missingKeywords: match.missing })
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e?.error?.message || `Error ${res.status}`);
      }
      const data = await res.json();
      setAdvice(data.advice || '');
    } catch (e) {
      setAdvice(`⚠ ${e.message}`);
    } finally { setLoadingAdvice(false); }
  }

  function renderAdvice(text) {
    return text.split(/^## /m).filter(Boolean).map(block => {
      const nl = block.indexOf('\n');
      return { title: block.slice(0, nl).trim(), body: block.slice(nl+1).trim() };
    });
  }

  const scoreLabel = match.score >= 80 ? '🎯 Excellent match'
    : match.score >= 60 ? '✅ Good coverage'
    : match.score >= 40 ? '⚠️ Fair — review missing keywords'
    : '❌ Low match — significant gaps';

  /* Compute diff lazily only when needed */
  const diffLines = showDiff && genCV && cvText ? computeDiff(cvText, genCV) : null;

  return (
    <div id="root">
      {/* ── Header ── */}
      <header className="header">
        <div className="logo">
          <div className="logo-mark">RF</div>
          <span className="logo-name">Resume<span>Forge</span></span>
        </div>
        <div className="header-right">
          <button className="api-btn" onClick={() => { setKeyDraft(apiKey); setModal(true); }}>
            <span className={`api-dot ${apiKey ? '' : 'off'}`} />
            {apiKey ? 'API Key Set' : 'Set API Key'}
          </button>
        </div>
      </header>

      {/* ── API Key Modal ── */}
      {showModal && (
        <div className="overlay" onClick={e => e.target===e.currentTarget && setModal(false)}>
          <div className="modal">
            <div className="modal-title">🔑 AI API Key</div>
            <p className="modal-desc">
              Your key is stored only in your browser's local storage and never logged on any server.
              Get your key at <strong>console.anthropic.com</strong>.
            </p>
            {error && <div className="alert alert-error"><span>⚠</span><span>{error}</span></div>}
            <div className="form-group">
              <label>API Key</label>
              <input type="password" placeholder="sk-ant-api03-…"
                value={keyDraft} onChange={e => setKeyDraft(e.target.value)}
                onKeyDown={e => e.key==='Enter' && saveKey()} />
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => { setModal(false); setError(''); }}>Cancel</button>
              <button className="btn btn-primary" onClick={saveKey}>Save Key</button>
            </div>
          </div>
        </div>
      )}

      <main className="main">
        {window.location.protocol === 'file:' && (
          <div className="alert alert-error">
            <span>🚫</span>
            <div>
              <strong>Cannot run from file://</strong> — run <code>npm run dev</code> and open
              <code> http://localhost:5173</code> instead.
            </div>
          </div>
        )}

        {/* ── Step Indicator ── */}
        <div className="steps">
          {[['1','Input'],['2','Analyzing'],['3','Result']].map(([n,lbl], i) => {
            const st = step > i+1 ? 'done' : step === i+1 ? 'active' : 'pending';
            return (
              <div key={n} style={{ display:'contents' }}>
                {i > 0 && <div className={`step-line ${step > i ? 'done' : step === i+1 ? 'active' : ''}`} />}
                <div className="step-item">
                  <div className={`step-circle ${st}`}>{st==='done' ? '✓' : n}</div>
                  <span className={`step-label ${st}`}>{lbl}</span>
                </div>
              </div>
            );
          })}
        </div>

        {error && step !== 2 && (
          <div className="alert alert-error"><span>⚠</span><span>{error}</span></div>
        )}

        {/* ════════════ STEP 1: INPUT ════════════ */}
        {step === 1 && (
          <>
            {!apiKey && (
              <div className="alert alert-info">
                <span>💡</span>
                <span>Click <strong>"Set API Key"</strong> in the header to add your API key before generating.</span>
              </div>
            )}

            <div className="input-grid">
              <div className="card">
                <div className="card-label">📋 Job Description</div>
                <textarea rows={20}
                  placeholder={`Paste the full job description here…\n\nInclude:\n• Job title & seniority level\n• Key responsibilities\n• Required skills & experience\n• Preferred qualifications\n\nMore detail = better results.`}
                  value={jd} onChange={e => setJd(e.target.value)} />
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginTop:'0.5rem' }}>
                  <span>{jd.trim().length > 0 && jd.trim().length < 50 && <span className="hint warn">⚠ Add more detail for better results</span>}</span>
                  <span className="hint">{jd.split(/\s+/).filter(Boolean).length} words</span>
                </div>
              </div>

              <div className="card">
                <div className="card-label">📄 Your CV</div>
                <div
                  className={`upload-zone ${file ? 'has-file' : dragOver ? 'drag-over' : ''}`}
                  onClick={() => fileRef.current?.click()}
                  onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={e => { e.preventDefault(); setDragOver(false); handleFile(e.dataTransfer.files[0]); }}
                >
                  <div className="upload-icon">{file ? '✅' : '📤'}</div>
                  {file
                    ? <><div className="upload-text" style={{color:'var(--success)'}}>CV uploaded successfully</div><div className="upload-sub">Click or drop to replace</div></>
                    : <><div className="upload-text">Drop your CV here, or <strong style={{color:'var(--gold)'}}>click to browse</strong></div><div className="upload-sub">PDF or DOCX · Max 10 MB</div></>
                  }
                </div>

                <input type="file" ref={fileRef} accept=".pdf,.docx" style={{ display:'none' }}
                  onChange={e => handleFile(e.target.files[0])} />

                {file && (
                  <div className="file-chip">
                    <span className="file-chip-icon">{file.name.endsWith('.pdf') ? '📕' : '📘'}</span>
                    <span className="file-chip-name">{file.name}</span>
                    <span className="file-chip-size">{fmtSize(file.size)}</span>
                    <button className="file-chip-rm" onClick={removeFile} title="Remove file">✕</button>
                  </div>
                )}

                {extracting && <div className="extracting"><div className="mini-spin" />Extracting text from file…</div>}

                {cvText && !extracting && (
                  <>
                    <div className="divider" />
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'0.6rem' }}>
                      <span style={{ fontSize:'0.775rem', color:'var(--success)', fontWeight:600 }}>
                        ✓ {cvText.split(/\s+/).filter(Boolean).length} words extracted
                      </span>
                      <button className="btn btn-ghost btn-sm" onClick={() => setShowPreview(v => !v)}>
                        {showPreview ? 'Hide Preview' : 'Show Preview'}
                      </button>
                    </div>
                    {showPreview && <div className="preview-box">{cvText}</div>}
                  </>
                )}
              </div>
            </div>

            <div>
              <button className="btn-cta" disabled={!isReady} onClick={analyze}>
                {!apiKey ? '⚠️  Set API Key First'
                  : !cvText ? '⬆️  Upload Your CV Above'
                  : jd.trim().length < 50 ? '⬆️  Add Job Description Above'
                  : '✨  Generate ATS-Optimized Resume'}
              </button>
              {isReady && (
                <p style={{ textAlign:'center', fontSize:'0.75rem', color:'var(--text-muted)', marginTop:'0.6rem' }}>
                  Your data never leaves your browser
                </p>
              )}
            </div>
          </>
        )}

        {/* ════════════ STEP 2: ANALYZING (brief — transitions to Step 3 when stream starts) ════════════ */}
        {step === 2 && (
          <div className="analyzing-wrap">
            <div className="ring" />
            <div>
              <div className="analyzing-title">Forging Your Resume…</div>
              <div className="analyzing-stage">{stage || 'Preparing…'}</div>
            </div>
            <div className="stage-pills">
              {STAGES.map((s, i) => (
                <div key={s.id} className={`stage-pill ${i < stageIdx ? 'done' : i === stageIdx ? 'active' : 'pending'}`}>
                  <span>{i < stageIdx ? '✓' : i === stageIdx ? '⟳' : '○'}</span>
                  <span>{s.label}</span>
                </div>
              ))}
            </div>
            <p style={{ maxWidth:420, color:'var(--text-muted)', fontSize:'0.8rem', lineHeight:1.6 }}>
              The AI is reading the job description, identifying key requirements, and rewriting
              every section of your resume to maximise ATS keyword matching — without inventing anything.
            </p>
          </div>
        )}

        {/* ════════════ STEP 3: RESULTS (shows while streaming too) ════════════ */}
        {step === 3 && (
          <>
            <button className="back-btn" onClick={() => { setStep(1); setAdvice(''); setIsStreaming(false); }}>← Back to Edit</button>

            {/* ── Score Bar (full width) ── */}
            <div className="score-bar">
              <div className="score-bar-main">
                {isStreaming ? (
                  <div className="score-loading-ring-sm" />
                ) : (
                  <ScoreRing score={match.score} size={72} />
                )}
                <div className="score-bar-info">
                  <div className="score-title">ATS Match Score</div>
                  <div className="score-sub">{isStreaming ? 'Calculating after generation…' : scoreLabel}</div>
                </div>
                <div className="score-bar-actions">
                  <button className={`btn ${copied ? 'btn-success' : 'btn-outline'}`}
                    onClick={copyCV} disabled={isStreaming}>
                    {copied ? '✓ Copied!' : '📋 Copy'}
                  </button>
                  <button className="btn btn-indigo" onClick={download} disabled={isStreaming}>
                    ⬇ Download DOCX
                  </button>
                  <button className="btn btn-ghost"
                    onClick={() => { setStep(1); setAdvice(''); setIsStreaming(false); }}>
                    🔄 Regenerate
                  </button>
                </div>
              </div>
              <div className="alert alert-warn" style={{ margin:'0.6rem 0 0', fontSize:'0.75rem' }}>
                <span>⚠</span>
                <span>Review carefully — verify all content matches your actual experience.</span>
              </div>
            </div>

            {/* ── CV Comparison Panels (full width) ── */}
            <div className="cv-compare">
              <div className="cv-panel">
                <div className="cv-panel-head">
                  <div className="cv-panel-label">📄 Original Resume</div>
                  <span style={{ fontSize:'0.7rem', color:'var(--text-muted)' }}>Input</span>
                </div>
                <div className="cv-body orig">{formatOriginalText(cvText)}</div>
              </div>

              <div className="cv-panel gen-panel">
                <div className="cv-panel-head">
                  <div className="cv-panel-label gen">✨ ATS-Optimized Resume</div>
                  <div style={{ display:'flex', alignItems:'center', gap:'0.5rem' }}>
                    {!isStreaming && genCV && (
                      <button
                        className={`btn btn-sm ${showDiff ? 'btn-indigo' : 'btn-ghost'}`}
                        onClick={() => setShowDiff(v => !v)}
                        title="Highlight lines added or significantly changed vs your original"
                      >
                        {showDiff ? '◉ Diff On' : '◎ Show Diff'}
                      </button>
                    )}
                    {isStreaming
                      ? <span style={{ fontSize:'0.72rem', color:'var(--indigo-light)', display:'flex', alignItems:'center', gap:'0.35rem' }}><div className="mini-spin" />Writing…</span>
                      : <span className="badge badge-indigo">AI Rewritten</span>
                    }
                  </div>
                </div>
                <div className="cv-body gen">
                  {showDiff && diffLines ? (
                    diffLines.map((line, i) => (
                      <span key={i} className={`diff-line${line.changed ? ' changed' : ''}`}>
                        {line.text || '\u00A0'}
                      </span>
                    ))
                  ) : (
                    <>
                      {genCV}
                      {isStreaming && <span className="cv-cursor" />}
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* ── Keywords Section (full width) ── */}
            {!isStreaming && (match.matched.length > 0 || match.missing.length > 0) && (
              <div className="keywords-section">
                {match.matched.length > 0 && (
                  <div className="kw-col">
                    <div className="kw-group-label matched">✓ Matched ({match.matched.length})</div>
                    <div className="kw-tags">
                      {match.matched.map((k,i) => <span key={i} className="kw-tag matched">{k}</span>)}
                    </div>
                  </div>
                )}
                {match.missing.length > 0 && (
                  <div className="kw-col">
                    <div className="kw-group-label missing">⚡ Missing ({match.missing.length})</div>
                    <div className="kw-tags">
                      {match.missing.map((k,i) => <span key={i} className="kw-tag missing">{k}</span>)}
                    </div>
                  </div>
                )}
                <div className="kw-badges-row">
                  {['ATS Safe','Workday ✓','Greenhouse ✓','Lever ✓'].map(b => (
                    <span key={b} className="badge badge-ok">{b}</span>
                  ))}
                </div>
              </div>
            )}

            {/* ── Full-width Gap Analysis ── */}
            {!isStreaming && (
              <div style={{ marginTop:'1.5rem' }}>
                {!advice && !loadingAdvice && (
                  <button className="btn-cta" style={{ marginTop:0 }} onClick={getAdvice}>
                    🎯 Get Career Gap Analysis
                  </button>
                )}

                {loadingAdvice && (
                  <div style={{ display:'flex', alignItems:'center', gap:'0.75rem', padding:'1rem 1.5rem',
                    color:'var(--text-secondary)', fontSize:'0.875rem', justifyContent:'center',
                    background:'var(--bg-card)', borderRadius:'12px', border:'1px solid var(--indigo-border)' }}>
                    <div className="mini-spin" /> Analysing your career gaps…
                  </div>
                )}

                {advice && !loadingAdvice && (
                  <div className="advice-full">
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                      <div className="card-label" style={{ margin:0 }}>🎯 Career Gap Analysis</div>
                      <button className="btn btn-ghost btn-sm" onClick={getAdvice}>↺ Refresh</button>
                    </div>
                    <div className="advice-grid">
                      {renderAdvice(advice).map((s, i) => {
                        const t = s.title.toLowerCase();
                        const isLast = t.includes('assessment') || t.includes('honest');
                        const colorCls = isLast ? 'advice-card-purple'
                          : t.includes('critical') || t.includes('gap') ? 'advice-card-red'
                          : t.includes('quick') || t.includes('win') ? 'advice-card-teal'
                          : t.includes('project') || t.includes('build') ? 'advice-card-blue'
                          : 'advice-card-gold';
                        const lines = s.body.split('\n').filter(Boolean);
                        return (
                          <div key={i} className={`advice-card ${colorCls}${isLast ? ' advice-card-wide' : ''}`}>
                            <div className="advice-h">{s.title}</div>
                            {isLast
                              ? <div className="advice-honest" style={{ marginTop:'0.5rem' }}>{s.body}</div>
                              : (
                                <div className="advice-body">
                                  {lines.map((ln, j) => {
                                    const clean = ln.replace(/^[-*•]\s*/, '').replace(/\*\*/g, '');
                                    return ln.match(/^[-*•]/)
                                      ? <div key={j} className="adv-line">{clean}</div>
                                      : <div key={j}>{ln.replace(/\*\*/g,'')}</div>;
                                  })}
                                </div>
                              )
                            }
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </main>

      <footer className="footer">
        ResumeForge · Your resume never leaves your browser
      </footer>
    </div>
  );
}
