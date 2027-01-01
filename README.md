# School Result Generation App (v2.0)

Unified, **100% offline-ready** Electron desktop application for generating student terminal reports across multiple schools from Excel workbooks.

## Supported Schools

- **FR IDIKU MEMORIAL COLLEGE** (`fr-idiku` — Principal, navy theme)
- **IMMACULATE CONCEPTION NUR/PRY SCHOOL** (`icps` — Head Teacher, emerald theme)

Each school has its own logo, signature, watermark, theme colors, comment titles, configurable thresholds, and isolated Result History.

## Features

- **School Switcher** in the header — instant branding/asset/history switching.
- **Multi-sheet Excel Import** with strict validation (`Test` 0–30, `Exam` 0–70, exact row/column/letter error reporting) and automatic worksheet picker.
- **Single Unified Report Template** for preview, single PDF, combined bulk A4 PDF, and ZIP archive of individual PDFs.
- **Term Cumulative Calculation** — choose equal-weight `(T1 + T2 + T3) / 3` or legacy running average `(T2 Cum + T3) / 2`.
- **Tie-aware Rankings** across subjects, overall positions, Pass/Weak Pass/Fail summary, and Excel export.
- **Add / Edit / Delete Students** with optional Affective & Psychomotor domain ratings and custom Teacher / Principal (Head Teacher) comments.
- **Score Boost & Undo**, **Student Search**, **RFC-4180 CSV Export**, **Interactive Analytics Charts** (Chart.js), and **JSON History Backup/Restore**.
- **Fully Offline** — all libraries (`xlsx`, `jspdf`, `html2canvas`, `jszip`, `FileSaver`, `chart.js`) are bundled locally in `vendor/`.

## Running Locally

```powershell
npm install
npm start
```

## Building the Windows Portable `.exe`

```powershell
npm run build
```

Output is written to `dist/School Result Generation App 2.0.0.exe`.

## Adding Another School

1. Place the school's `logo.png` and `sign.png` in `assets/schools/<id>/`.
2. Add an entry to `window.SCHOOLS` in `schools.js`.
