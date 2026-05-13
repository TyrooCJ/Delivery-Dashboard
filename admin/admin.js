/**
 * admin.js — CJ CPS Admin Panel
 *
 * Flow:
 *  1. Admin uploads Net Fee file (+ optionally Gross Fee file)
 *  2. Parser extracts unique advertiser CIDs from the crosstab
 *  3. Cross-check against advertisers already in IndexedDB
 *  4. If NEW CIDs found → show modal asking for: Geo, PoD, Program, Serviced
 *     (Book auto = "New Book", Status auto = "Live")
 *  5. Admin fills in details, clicks Save → new advertisers written to DB
 *  6. Preview screen shown → Admin commits actuals
 */

const ADMIN_PASSWORD = 'cjcps2026'; // Change this — never shown in UI

const MONTH_ALIASES = {
  'apr':'Apr','april':'Apr','may':'May','jun':'Jun','june':'Jun',
  'jul':'Jul','july':'Jul','aug':'Aug','august':'Aug',
  'sep':'Sep','sept':'Sep','september':'Sep','oct':'Oct','october':'Oct',
  'nov':'Nov','november':'Nov','dec':'Dec','december':'Dec',
};
const DAYS_IN_MONTH = {Jan:31,Feb:28,Mar:31,Apr:30,May:31,Jun:30,Jul:31,Aug:31,Sep:30,Oct:31,Nov:30,Dec:31};

const GEO_OPTIONS      = ['IN','SEA','CJ BD','KR','VN','APAC, Others'];
const PROGRAM_OPTIONS  = ['FPM','SS','GC','NA','Agency'];
const POD_OPTIONS      = ['Tanya Jain','Mukund Toshniwal','Praneeth Bajaj','Shreya Grover',
                          'Pooja Chouhan','Katie Vo','Null'];

function parseDateFull(s) {
  const m = String(s).trim().match(/(\d+)\s+(\w+)\s+(\d{4})/);
  if (!m) return null;
  const month = MONTH_ALIASES[m[2].toLowerCase()];
  return month ? { month, day: parseInt(m[1], 10) } : null;
}
function parseDateToMonth(s) { const r = parseDateFull(s); return r ? r.month : null; }

/**
 * Normalize a CID for comparison: strip BOM, unicode spaces, non-digit chars,
 * then return the pure numeric string. Returns '' if not a valid CID.
 */
function normalizeCID(raw) {
  // Remove BOM (\uFEFF), zero-width spaces, and all non-digit characters
  return String(raw).replace(/[\uFEFF\u200B\u00A0\s]/g, '').replace(/[^\d]/g, '');
}

/**
 * Validate that a parsed advertiser CID looks like a real CJ CID:
 * must be purely numeric and at least 4 digits long.
 */
function isValidAdvCID(cid) {
  const n = normalizeCID(cid);
  return n.length >= 4 && /^\d+$/.test(n);
}

// ── STATE ─────────────────────────────────────────────────────────────
let netParsed        = null;
let grossParsed      = null;
let mergedRows       = [];
let dataCoverage     = {};
let pendingNewAdvs   = []; // [{cid, advertiserName}] waiting for modal input

// ── UTILS ─────────────────────────────────────────────────────────────
function el(id) { return document.getElementById(id); }
function showToast(msg, isErr) {
  const t = el('toast');
  t.textContent = msg;
  t.style.borderColor = isErr ? 'var(--red)' : 'var(--accent)';
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 3500);
}

// ── AUTH ──────────────────────────────────────────────────────────────
el('loginBtn').addEventListener('click', tryLogin);
el('passInput').addEventListener('keydown', e => { if (e.key === 'Enter') tryLogin(); });

function tryLogin() {
  if (el('passInput').value === ADMIN_PASSWORD) {
    el('loginGate').style.display = 'none';
    el('adminPanel').style.display = 'block';
    DB.bootstrapStaticData();
    loadDBStats();
  } else {
    el('passInput').value = '';
    el('passInput').placeholder = 'Incorrect — try again';
    el('passInput').style.borderColor = 'var(--red)';
    setTimeout(() => { el('passInput').placeholder = 'Enter password'; el('passInput').style.borderColor = ''; }, 2000);
  }
}

// ── FILE READ ─────────────────────────────────────────────────────────
async function readFileSmart(file) {
  try {
    return await new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = e => { const t = e.target.result; (t && t.includes('Dimension')) ? res(t) : rej(); };
      fr.onerror = rej;
      fr.readAsText(file, 'utf-16');
    });
  } catch {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = e => res(e.target.result);
      fr.onerror = rej;
      fr.readAsText(file, 'utf-8');
    });
  }
}

// ── UPLOAD ZONES ──────────────────────────────────────────────────────
function setupZone(zoneId, fileInputId, type) {
  const zone = el(zoneId), inp = el(fileInputId);
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault(); zone.classList.remove('drag-over');
    const f = [...e.dataTransfer.files].find(f => f.name.toLowerCase().endsWith('.csv'));
    if (f) handleFile(f, type); else showToast('Please drop a .csv file', true);
  });
  zone.addEventListener('click', () => inp.click());
  inp.addEventListener('change', e => { if (e.target.files[0]) handleFile(e.target.files[0], type); });
}
setupZone('uploadZoneNet',   'csvFileNet',   'net');
setupZone('uploadZoneGross', 'csvFileGross', 'gross');
el('clearPreview').addEventListener('click', resetAll);

function resetAll() {
  netParsed = null; grossParsed = null; mergedRows = []; dataCoverage = {}; pendingNewAdvs = [];
  el('previewSection').style.display = 'none';
  el('netStatus').textContent = ''; el('grossStatus').textContent = '';
  el('uploadLog').textContent = '';
  el('csvFileNet').value = ''; el('csvFileGross').value = '';
  el('uploadZoneNet').className = 'upload-zone';
  el('uploadZoneGross').className = 'upload-zone';
}

// ── HANDLE FILE ───────────────────────────────────────────────────────
async function handleFile(file, type) {
  const statusEl = el(type === 'net' ? 'netStatus' : 'grossStatus');
  const zoneEl   = el(type === 'net' ? 'uploadZoneNet' : 'uploadZoneGross');
  statusEl.className = 'upload-status';
  statusEl.textContent = `Parsing ${file.name}…`;

  let text;
  try { text = await readFileSmart(file); }
  catch { statusEl.className = 'upload-status err'; statusEl.textContent = '✗ Could not read file'; return; }

  if (!text.includes('Dimension 1')) {
    statusEl.className = 'upload-status err';
    statusEl.textContent = '✗ Not a CJ crosstab — "Dimension 1" header not found';
    return;
  }

  const result = parseCrosstab(text, type);
  if (!result) { statusEl.className = 'upload-status err'; statusEl.textContent = '✗ Parse failed'; return; }

  const { records, maxDayPerMonth } = result;

  if (type === 'net') {
    netParsed = records;
    Object.entries(maxDayPerMonth).forEach(([m, d]) => {
      dataCoverage[m] = Math.max(dataCoverage[m] || 0, d);
    });
    zoneEl.className = 'upload-zone loaded';

    // Stats for display
    const months  = [...new Set(records.map(r => Object.keys(r.monthTotals)).flat())].sort();
    const advs    = new Set(records.map(r => r.advCid));
    const pubs    = new Set(records.map(r => r.pubCid));
    const totNet  = records.filter(r => !r.isClicks).reduce((s,r) => s + Object.values(r.monthTotals).reduce((a,b)=>a+b,0), 0);
    const totClks = records.filter(r =>  r.isClicks).reduce((s,r) => s + Object.values(r.monthTotals).reduce((a,b)=>a+b,0), 0);
    const covStr  = Object.entries(maxDayPerMonth).map(([m,d]) => `${m}: day ${d}/${DAYS_IN_MONTH[m]||30}`).join(', ');
    statusEl.textContent = `✓ ${file.name} · ${advs.size} advertisers · ${pubs.size} publishers · Months: ${months.join(', ')} · Net Fee: $${totNet.toLocaleString('en-US',{maximumFractionDigits:0})} · Clicks: ${totClks.toLocaleString()} · Coverage: ${covStr}`;

    // ── Check for new advertisers before showing preview ──
    await checkForNewAdvertisers(records);
  } else {
    grossParsed = records;
    zoneEl.className = 'upload-zone loaded-gross';
    const months   = [...new Set(records.map(r => Object.keys(r.monthTotals)).flat())].sort();
    const totGross = records.reduce((s,r) => s + Object.values(r.monthTotals).reduce((a,b)=>a+b,0), 0);
    statusEl.textContent = `✓ ${file.name} · Months: ${months.join(', ')} · Gross: $${totGross.toLocaleString('en-US',{maximumFractionDigits:0})}`;
    buildPreview();
  }
}

// ── NEW ADVERTISER DETECTION ──────────────────────────────────────────
async function checkForNewAdvertisers(records) {
  // Get all known CIDs from DB — normalize both sides for reliable comparison
  const existing   = await DB.getAll('advertisers');
  const knownCIDs  = new Set(existing.map(a => normalizeCID(a.cid)));

  // Extract unique advertisers from the file (already validated as numeric by parseCrosstab)
  const advMap = {}; // normalizedCid → {cid, name}
  records.forEach(r => {
    if (r.advCid) {
      const norm = normalizeCID(r.advCid);
      if (!advMap[norm]) advMap[norm] = { cid: norm, advertiserName: r.advertiserName };
    }
  });

  // Find new ones not in DB
  const newAdvs = Object.values(advMap)
    .filter(({ cid }) => !knownCIDs.has(cid));

  if (newAdvs.length === 0) {
    // No new advertisers — go straight to preview
    buildPreview();
    return;
  }

  // Show modal
  pendingNewAdvs = newAdvs;
  showNewAdvModal(newAdvs);
}

// ── NEW ADVERTISER MODAL ──────────────────────────────────────────────
function showNewAdvModal(newAdvs) {
  el('newAdvCount').textContent = `${newAdvs.length} new account${newAdvs.length > 1 ? 's' : ''}`;

  el('newAdvForms').innerHTML = newAdvs.map((adv, i) => `
    <div class="new-adv-card" id="advCard_${i}">
      <div class="new-adv-card-header">
        <span class="new-adv-name">${adv.advertiserName}</span>
        <span class="new-adv-cid">${adv.cid}</span>
        <div class="new-adv-auto-tags">
          <span class="auto-tag auto-tag-new">New Book</span>
          <span class="auto-tag auto-tag-live">Live</span>
        </div>
      </div>
      <div class="new-adv-fields">

        <div class="field-group">
          <label>Program <span style="color:var(--red)">*</span></label>
          <select id="prog_${i}" required>
            <option value="">— Select —</option>
            ${PROGRAM_OPTIONS.map(p => `<option value="${p}">${p}</option>`).join('')}
          </select>
        </div>

        <div class="field-group">
          <label>Geo <span style="color:var(--red)">*</span></label>
          <select id="geo_${i}" required>
            <option value="">— Select —</option>
            ${GEO_OPTIONS.map(g => `<option value="${g}">${g}</option>`).join('')}
          </select>
        </div>

        <div class="field-group">
          <label>PoD (Delivery Person) <span style="color:var(--red)">*</span></label>
          <select id="pod_${i}" required>
            <option value="">— Select —</option>
            ${POD_OPTIONS.map(p => `<option value="${p}">${p}</option>`).join('')}
            <option value="__custom__">Other (type below)</option>
          </select>
          <input type="text" id="podCustom_${i}" placeholder="Enter name…"
            style="display:none;margin-top:6px" />
        </div>

        <div class="field-group">
          <label>Serviced Account <span style="color:var(--red)">*</span></label>
          <select id="svc_${i}" required>
            <option value="">— Select —</option>
            <option value="Yes">Yes</option>
            <option value="No">No</option>
          </select>
        </div>

      </div>
    </div>
  `).join('');

  // Show custom PoD input when "Other" selected
  newAdvs.forEach((_, i) => {
    el(`pod_${i}`).addEventListener('change', () => {
      el(`podCustom_${i}`).style.display =
        el(`pod_${i}`).value === '__custom__' ? 'block' : 'none';
    });
  });

  el('newAdvModal').style.display = 'flex';
}

// Modal: Skip button — proceed without saving new advertisers
el('modalSkipBtn').addEventListener('click', () => {
  el('newAdvModal').style.display = 'none';
  pendingNewAdvs = [];
  buildPreview();
});

// Modal: Save button — validate, save new advertisers, then show preview
el('modalSaveBtn').addEventListener('click', async () => {
  const newRecords = [];
  let hasError = false;

  pendingNewAdvs.forEach((adv, i) => {
    const program  = el(`prog_${i}`).value;
    const geo      = el(`geo_${i}`).value;
    const podRaw   = el(`pod_${i}`).value;
    const podCustom= el(`podCustom_${i}`).value.trim();
    const pod      = podRaw === '__custom__' ? podCustom : podRaw;
    const serviced = el(`svc_${i}`).value;

    // Highlight missing required fields
    [el(`prog_${i}`), el(`geo_${i}`), el(`svc_${i}`)].forEach(f => {
      f.classList.toggle('field-required', !f.value);
    });
    if (podRaw === '__custom__' && !podCustom) {
      el(`podCustom_${i}`).classList.add('field-required');
    }

    if (!program || !geo || !pod || !serviced) {
      hasError = true; return;
    }

    newRecords.push({
      cid:                   normalizeCID(adv.cid),
      advertiserName:        adv.advertiserName,
      bookOfBusiness:        'New Book',
      accountStatus:         'Live',
      program,
      geo,
      pod,
      servicedAccount:       serviced,
      productClassification: 'CPS',
      mtdClicks:             0,
      clickTargets:          {},  // no targets yet — admin can add manually later
    });
  });

  if (hasError) {
    showToast('Please fill all required fields (marked in red)', true);
    return;
  }

  // Save new advertisers to DB
  try {
    await DB.putMany('advertisers', newRecords);
    showToast(`✓ ${newRecords.length} new advertiser${newRecords.length>1?'s':''} added to database`);
    el('newAdvModal').style.display = 'none';
    pendingNewAdvs = [];
    buildPreview();
    loadDBStats(); // refresh stats to show updated advertiser count
  } catch (err) {
    showToast('Error saving advertisers: ' + err.message, true);
  }
});

// ── PARSE CROSSTAB ────────────────────────────────────────────────────
function parseCrosstab(text, type) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  let headerIdx = -1;
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    if (lines[i].includes('Dimension 1')) { headerIdx = i; break; }
  }
  if (headerIdx < 0) return null;

  const split  = line => line.split('\t').map(c => c.trim().replace(/^"|"$/g, ''));
  const hcols  = split(lines[headerIdx]);

  const dateCols       = {};
  const maxDayPerMonth = {};
  hcols.forEach((h, i) => {
    const parsed = parseDateFull(h);
    if (!parsed) return;
    dateCols[i] = parsed.month;
    maxDayPerMonth[parsed.month] = Math.max(maxDayPerMonth[parsed.month] || 0, parsed.day);
  });
  if (!Object.keys(dateCols).length) return null;

  const records = [];
  let curAdvCid = null, curAdvName = null;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cols   = split(lines[i]);
    const dim1   = cols[0] || '';
    const dim2   = cols[1] || '';
    const metric = cols[2] || '';

    if (dim1 && dim1 !== 'nan') {
      const p = dim1.split('|');
      const rawCid  = p[0].trim();
      const rawName = (p[1] || dim1).trim();

      // FILTER: only accept rows where the advertiser CID is a real numeric CJ CID.
      // This rejects junk rows: NB, EB, Total, %, summary lines, etc.
      if (isValidAdvCID(rawCid)) {
        curAdvCid  = normalizeCID(rawCid);
        curAdvName = rawName;
      } else {
        // Junk row — reset so subsequent publisher rows aren't attributed to a bad advertiser
        curAdvCid  = null;
        curAdvName = null;
      }
    }

    // Skip if no valid advertiser context, or missing required fields
    if (!curAdvCid || !metric || !dim2 || dim2 === 'nan') continue;

    const p2       = dim2.split('|');
    const pubCid   = p2[0].trim();
    const pubName  = (p2[1] || dim2).trim();
    const isClicks = metric.toLowerCase().includes('click');
    if (type === 'gross' && isClicks) continue;

    const monthTotals = {};
    Object.entries(dateCols).forEach(([ci, month]) => {
      const val = parseFloat((cols[ci] || '0').replace(/,/g, '')) || 0;
      if (val) monthTotals[month] = (monthTotals[month] || 0) + val;
    });
    if (!Object.keys(monthTotals).length) continue;

    records.push({ advCid: curAdvCid, advertiserName: curAdvName,
                   pubCid, publisherName: pubName, isClicks, monthTotals });
  }
  return { records, maxDayPerMonth };
}

// ── BUILD PREVIEW ─────────────────────────────────────────────────────
function buildPreview() {
  if (!netParsed && !grossParsed) return;

  const data = {};
  const ensure = (key, rec) => {
    if (!data[key]) data[key] = {
      advertiserName: rec.advertiserName, publisherName: rec.publisherName,
      advCid: rec.advCid, pubCid: rec.pubCid, month: rec.month,
      clicks: 0, netFee: 0, grossFee: 0,
    };
  };

  (netParsed || []).forEach(r => {
    Object.entries(r.monthTotals).forEach(([month, val]) => {
      const key = `${r.advCid}||${r.pubCid}||${month}`;
      ensure(key, { ...r, month });
      if (r.isClicks) data[key].clicks += val;
      else            data[key].netFee += val;
    });
  });

  (grossParsed || []).forEach(r => {
    Object.entries(r.monthTotals).forEach(([month, val]) => {
      const key = `${r.advCid}||${r.pubCid}||${month}`;
      ensure(key, { ...r, month });
      data[key].grossFee += val;
    });
  });

  mergedRows = Object.entries(data).map(([key, d]) => ({
    ...d,
    clicks:    Math.round(d.clicks),
    netFee:    Math.round(d.netFee   * 100) / 100,
    grossFee:  Math.round(d.grossFee * 100) / 100,
    reversals: Math.round((d.grossFee - d.netFee) * 100) / 100,
    uniqueKey: key.toLowerCase(),
  })).filter(r => r.clicks > 0 || r.netFee !== 0 || r.grossFee !== 0);

  if (!mergedRows.length) return;

  const months  = [...new Set(mergedRows.map(r => r.month))].sort();
  const advs    = new Set(mergedRows.map(r => r.advertiserName));
  const pubs    = new Set(mergedRows.map(r => r.publisherName));
  const totNet  = mergedRows.reduce((s,r) => s+r.netFee, 0);
  const totClks = mergedRows.reduce((s,r) => s+r.clicks, 0);
  const totRev  = mergedRows.reduce((s,r) => s+r.reversals, 0);
  const covStr  = Object.entries(dataCoverage)
    .map(([m,d]) => `${m}: day ${d}/${DAYS_IN_MONTH[m]||30} (${((d/(DAYS_IN_MONTH[m]||30))*100).toFixed(0)}%)`)
    .join(' · ');

  el('uploadStats').innerHTML =
    `<strong>${mergedRows.length}</strong> records · ${advs.size} advertisers · ${pubs.size} publishers · Months: <strong>${months.join(', ')}</strong><br>` +
    `Net Fee: <strong>$${totNet.toLocaleString('en-US',{maximumFractionDigits:0})}</strong> · Clicks: <strong>${totClks.toLocaleString()}</strong>` +
    (totRev ? ` · Reversals: <strong style="color:var(--red)">$${totRev.toLocaleString('en-US',{maximumFractionDigits:0})}</strong>` : '') +
    `<br><span style="color:var(--accent2);font-size:.8rem">📅 Coverage: ${covStr || 'Unknown'}</span>`;

  const preview = mergedRows.filter(r => r.netFee > 0 || r.clicks > 0).slice(0, 8);
  el('previewHead').innerHTML = `<tr>
    <th>Advertiser</th><th>Publisher</th><th>Month</th>
    <th>Clicks</th><th>Net Fee ($)</th><th>Gross Fee ($)</th><th>Reversals ($)</th>
  </tr>`;
  el('previewBody').innerHTML = preview.map(r => `<tr>
    <td>${r.advertiserName}</td>
    <td style="color:var(--text-dim)">${r.publisherName}</td>
    <td class="mono">${r.month}</td>
    <td class="mono">${r.clicks.toLocaleString()}</td>
    <td class="mono">${r.netFee.toFixed(2)}</td>
    <td class="mono" style="color:var(--text-dim)">${r.grossFee.toFixed(2)}</td>
    <td class="mono" style="color:${r.reversals < -0.01 ? 'var(--red)' : 'var(--text-dim)'}">${r.reversals.toFixed(2)}</td>
  </tr>`).join('');

  el('previewSection').style.display = 'block';
  el('uploadLog').textContent = '';
}

// ── COMMIT ────────────────────────────────────────────────────────────
el('commitBtn').addEventListener('click', async () => {
  if (!mergedRows.length) return;
  el('commitBtn').disabled = true;
  el('commitBtn').textContent = 'Saving…';
  try {
    const result = await DB.upsertActuals(mergedRows);
    const ts = new Date().toLocaleString('en-IN', { dateStyle:'medium', timeStyle:'short' });
    await DB.setMeta('lastUpload', ts);

    const existing = (await DB.getMeta('dataCoverage')) || {};
    const merged   = { ...existing };
    Object.entries(dataCoverage).forEach(([m, d]) => {
      merged[m] = Math.max(merged[m] || 0, d);
    });
    await DB.setMeta('dataCoverage', merged);

    el('uploadLog').className = 'upload-log';
    el('uploadLog').textContent = `✓ ${result.inserted} new · ${result.updated} updated · ${ts}`;
    showToast(`✓ ${result.inserted + result.updated} records committed`);
    loadDBStats();
    resetAll();
  } catch (err) {
    el('uploadLog').className = 'upload-log error';
    el('uploadLog').textContent = '✗ ' + err.message;
    showToast('Error: ' + err.message, true);
  } finally {
    el('commitBtn').disabled = false;
    el('commitBtn').textContent = '✓ Commit to Database';
  }
});

// ── DB STATS ──────────────────────────────────────────────────────────
async function loadDBStats() {
  const [advertisers, actuals, coverage] = await Promise.all([
    DB.getAll('advertisers'), DB.getAll('actuals'), DB.getMeta('dataCoverage')
  ]);
  const months  = [...new Set(actuals.map(r => r.month))].sort();
  const totNet  = actuals.reduce((s,r) => s+(r.netFee||0), 0);
  const totClks = actuals.reduce((s,r) => s+(r.clicks||0), 0);
  const covStr  = coverage
    ? Object.entries(coverage).map(([m,d]) => `${m}: day ${d}/${DAYS_IN_MONTH[m]||30}`).join(', ')
    : 'Not set — upload a file to detect';

  el('dbStats').innerHTML = `
    <div class="db-stat"><div class="db-stat-val">${advertisers.length}</div><div class="db-stat-label">Advertisers in DB</div></div>
    <div class="db-stat"><div class="db-stat-val">${actuals.length.toLocaleString()}</div><div class="db-stat-label">Actual Records</div></div>
    <div class="db-stat"><div class="db-stat-val">${months.length ? months.join(', ') : '—'}</div><div class="db-stat-label">Months Uploaded</div></div>
    <div class="db-stat">
      <div class="db-stat-val">$${(totNet/1000).toFixed(1)}K</div>
      <div class="db-stat-label">Total Net Fee · ${(totClks/1e6).toFixed(2)}M Clicks</div>
    </div>
  `;
  const covDiv = document.createElement('div');
  covDiv.style.cssText = 'margin-top:10px;font-size:.75rem;font-family:var(--font-mono);color:var(--accent2)';
  covDiv.textContent = `📅 Data coverage: ${covStr}`;
  el('dbStats').appendChild(covDiv);
}

el('refreshStatsBtn').addEventListener('click', loadDBStats);
el('clearActualsBtn').addEventListener('click', async () => {
  if (!confirm('Clear ALL actuals and coverage data?\nCannot be undone.')) return;
  await DB.clearActuals();
  await DB.setMeta('dataCoverage', {});
  showToast('All actuals cleared');
  loadDBStats();
});

/**
 * Wipe & Reseed — clears the advertisers store completely and re-seeds from JSON.
 * Use this to fix corrupted advertiser records (e.g. junk rows from bad parses).
 * Actuals are preserved; only the static advertiser metadata is reset.
 */
el('wipeReseedBtn').addEventListener('click', async () => {
  if (!confirm(
    'This will wipe ALL advertiser metadata and re-seed from the original JSON files.\n' +
    'Actuals/uploads are preserved.\n\n' +
    'Use this to fix corrupted advertiser records (e.g. junk names like "0.36%").\n\n' +
    'Continue?'
  )) return;

  try {
    const db = await DB.openDB();

    // Clear advertisers and feeTargets stores
    await new Promise((res, rej) => {
      const tx = db.transaction(['advertisers', 'feeTargets'], 'readwrite');
      tx.objectStore('advertisers').clear();
      tx.objectStore('feeTargets').clear();
      tx.oncomplete = res;
      tx.onerror = e => rej(e.target.error);
    });

    // Re-fetch and re-seed from JSON files (relative to admin/)
    const [advRes, feeRes] = await Promise.all([
      fetch('../data/advertisers.json'),
      fetch('../data/fee_targets.json'),
    ]);
    const advertisers = await advRes.json();
    const feeTargets  = await feeRes.json();

    await DB.putMany('advertisers', advertisers);
    await DB.putMany('feeTargets', feeTargets);

    showToast(`✓ Re-seeded ${advertisers.length} advertisers, ${feeTargets.length} fee targets`);
    loadDBStats();
  } catch (err) {
    showToast('Wipe & Reseed failed: ' + err.message, true);
  }
});
