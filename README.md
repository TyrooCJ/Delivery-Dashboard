# CJ CPS Performance Dashboard — CY26

A fully client-side analytics dashboard for tracking CJ CPS book-of-business performance against AOP targets.

## 📁 Repository Structure

```
cj-dashboard/
├── index.html              ← Main public dashboard
├── css/
│   └── dashboard.css       ← All dashboard styles
├── js/
│   ├── db.js               ← IndexedDB persistence layer
│   └── dashboard.js        ← Dashboard logic & charts
├── admin/
│   ├── index.html          ← Password-protected admin panel
│   ├── admin.css           ← Admin styles
│   └── admin.js            ← Upload & DB management logic
├── data/
│   ├── advertisers.json    ← Seeded advertiser targets & metadata
│   └── fee_targets.json    ← Monthly fee (AOP) targets by advertiser
└── README.md
```

## 🚀 How to Deploy

### Option A — GitHub Pages (Recommended)
1. Upload all files to a GitHub repository (keep folder structure intact)
2. Go to **Settings → Pages → Source → Deploy from branch → main / root**
3. Your dashboard will be live at `https://<username>.github.io/<repo-name>/`

### Option B — Any static host (Netlify, Vercel, etc.)
Just drop the folder root into their drag-and-drop deploy.

### Option C — Local
Open `index.html` directly in a browser (Chrome/Edge recommended — IndexedDB works best).

---

## 👤 Admin Access

Navigate to `/admin/index.html` (or click **⚙ Admin** in the top bar).

**Default password:** `cjcps2026`

> To change the password, edit line 8 of `admin/admin.js`:
> ```js
> const ADMIN_PASSWORD = 'your_new_password';
> ```

---

## 📤 Uploading Actuals

The admin panel accepts a **CSV file** with actuals (Net Fee, Gross Fee, Clicks) at the advertiser × publisher level.

### Required CSV Columns

| Field | Accepted Headers |
|-------|-----------------|
| Month | `month`, `Month`, `Period` |
| Advertiser | `Advertiser Name`, `advertiser`, `Client` |
| Publisher | `Publisher Name`, `publisher`, `pub_name` |
| Net Fee | `Net Fee`, `net_fee`, `Revenue` |
| Gross Fee | `Gross Fee`, `gross_fee` |
| Clicks | `Clicks`, `clicks`, `Clicks Delivered` |

### Deduplication Logic
Records are keyed by **advertiser + publisher + month**. Re-uploading the same data (or a full dataset that includes already-uploaded months) will **update** existing records rather than duplicate them. You can safely upload full data dumps.

### Month Format
Use short names: `Apr`, `May`, `Jun`, `Jul`, `Aug`, `Sep`, `Oct`, `Nov`, `Dec`  
Full names also work: `April`, `May`, `June`, etc.

---

## 📊 Dashboard Features

### Filters
- **Book of Business** toggle: All / Existing / New
- **Month** selector (Apr–Dec 2026)
- **Program** dropdown: FPM, SS, GC, NA, Agency
- **Geo** dropdown (auto-populated from data)
- **Account Status**: Live / Churned
- **Serviced Account**: Yes / No
- **PoD** (delivery team person)

### KPI Strip
| Metric | Source |
|--------|--------|
| Fee Delivered vs Target | Actuals upload vs AOP targets |
| Clicks Delivered vs Target | Actuals / MTD clicks vs click targets |
| Publishers Added | Count of Live accounts |
| Publishers Lost | Count of Churned accounts |
| Active Advertisers | Filtered advertiser count |

### Charts
- **Fee Target vs Delivered** — monthly or cumulative bar chart
- **Clicks Target vs Delivered** — monthly or cumulative bar chart
- **Top 10 Advertisers by Clicks** — horizontal bar
- **Performance by Program** — donut
- **Performance by Geo** — donut

### Tables
- **Advertiser View** — all target & delivered metrics per advertiser, sortable, searchable, exportable
- **Publisher View** — publisher-level actuals (available after CSV upload)

---

## 🔄 Data Flow

```
Static targets (advertisers.json, fee_targets.json)
  → Auto-seeded into browser IndexedDB on first visit

Admin uploads actuals CSV daily
  → Parsed, deduplicated, merged into IndexedDB actuals store

Dashboard reads from IndexedDB
  → All charts & KPIs update in real-time
  → No server required
```

---

## 🛠 Updating Targets

To update static targets (e.g. add new advertisers mid-year):
1. Edit `data/advertisers.json` or `data/fee_targets.json`
2. Push to GitHub
3. Users may need to clear their browser's IndexedDB for changes to seed (or you can bump `DB_VERSION` in `js/db.js` to force re-seed)

---

## 📌 Notes

- All data is stored **client-side** in the browser's IndexedDB. There is no backend server.
- Each user's browser has its own database. If you want shared data across users, you'd need a backend.
- The admin password is stored in plain text in `admin.js` — suitable for internal team use; not recommended for public-facing sensitive data.
- No external services, no tracking, no dependencies beyond Chart.js (CDN).
