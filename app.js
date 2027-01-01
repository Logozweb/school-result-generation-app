(() => {
    'use strict';

    // Storage keys
    const STORAGE_KEYS = {
        activeSchool: 'srg_active_school_v2',
        settings: 'srg_school_settings_v2',
        history: 'srg_result_history_v2',
        legacyHistory: 'resultHistory'
    };

    const TERM_ORDER = ['FIRST TERM', 'SECOND TERM', 'THIRD TERM'];
    const RATING_GRADES = ['', 'A', 'B', 'C', 'D', 'E'];

    // App state
    let currentSchool = window.SCHOOLS[0];
    let students = [];
    let editIndex = -1;
    let isAddingStudent = false;
    let detectedNameCorrections = [];
    let pendingWorkbook = null;
    let lastAutoFilledSheetName = '';
    let lastBoostSnapshot = null;
    let previewStudentIndex = -1;
    let toastTimer = null;
    let toastHideTimer = null;
    let activeCharts = [];
    let countAnimationTimers = Object.create(null);

    // ---------- Safe Storage Helpers ----------
    function safeStorageGet(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (err) {
            console.error(`Storage read failed for ${key}:`, err);
            return fallback;
        }
    }

    function safeStorageSet(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
            return true;
        } catch (err) {
            console.error(`Storage write failed for ${key}:`, err);
            showToast('Storage quota exceeded or unavailable! Export a JSON backup and delete old entries.', 'error');
            return false;
        }
    }

    // ---------- Escaping & Normalization ----------
    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text == null ? '' : String(text);
        return div.innerHTML;
    }

    function escapeAttr(text) {
        return escapeHtml(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function sanitizeFileName(name) {
        return String(name || 'Report')
            .trim()
            .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
            .replace(/\s+/g, '_')
            .replace(/_+/g, '_')
            .slice(0, 80) || 'Report';
    }

    function normalizeLookupKey(text) {
        return String(text || '').trim().replace(/\s+/g, ' ').toUpperCase();
    }

    function normalizeNameForMatching(name) {
        return String(name || '')
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ');
    }

    function round2(val) {
        const n = Number(val);
        return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
    }

    function getDefaultSession() {
        const year = new Date().getFullYear();
        return `${year}/${year + 1}`;
    }

    function getFormContext() {
        const session = (document.getElementById('sessionYear').value || '').trim() || getDefaultSession();
        const class1 = (document.getElementById('class1').value || '').trim() || 'Unnamed Class';
        const termSession = normalizeLookupKey(document.getElementById('termSession').value || 'FIRST TERM');
        const vacationDate = (document.getElementById('vacationDate').value || '').trim() || 'N/A';
        const resumptionDate = (document.getElementById('resumptionDate').value || '').trim() || 'N/A';
        return { session, class1, termSession, vacationDate, resumptionDate };
    }

    // ---------- School Switching & Settings ----------
    function getAllSettingsMap() {
        const map = safeStorageGet(STORAGE_KEYS.settings, {});
        return map && typeof map === 'object' ? map : {};
    }

    function getActiveSettings() {
        const map = getAllSettingsMap();
        return Object.assign({}, currentSchool.defaults, map[currentSchool.id] || {});
    }

    function saveActiveSettings(newSettings) {
        const map = getAllSettingsMap();
        map[currentSchool.id] = {
            passThreshold: Number(newSettings.passThreshold),
            weakPassThreshold: Number(newSettings.weakPassThreshold),
            cumulativeMode: newSettings.cumulativeMode === 'legacy-running' ? 'legacy-running' : 'equal-3term',
            pdfQuality: Math.min(0.98, Math.max(0.65, Number(newSettings.pdfQuality) || 0.85))
        };
        return safeStorageSet(STORAGE_KEYS.settings, map);
    }

    function applySchoolBranding(school, options = {}) {
        currentSchool = school;
        try {
            localStorage.setItem(STORAGE_KEYS.activeSchool, school.id);
        } catch (_) { /* ignore */ }

        const root = document.documentElement;
        root.style.setProperty('--primary', school.theme.primary);
        root.style.setProperty('--primary-hover', school.theme.primaryHover);
        root.style.setProperty('--accent', school.theme.accent);

        document.title = school.name;
        document.getElementById('app-title').textContent = school.appTitle;
        document.getElementById('app-subtitle').textContent = `${school.diocese} • ${school.address}`;
        document.getElementById('school-logo-preview').src = school.logo;
        document.getElementById('edit-head-comment-label').textContent = `Custom ${school.headTitle}'s Comment (leave blank for auto)`;
        document.getElementById('settings-title').textContent = `${school.shortName} Settings`;

        const select = document.getElementById('school-select');
        if (select.value !== school.id) select.value = school.id;

        updateThresholdLabels();
        updateLegacyImportVisibility();

        if (!options.silent) {
            recomputeAllMetricsAndPositions();
            updateStudentList();
            if (document.getElementById('history-list').style.display !== 'none') {
                loadHistory();
            }
            showToast(`Switched to ${school.name}`, 'info');
        }
    }

    function initSchoolSwitcher() {
        const select = document.getElementById('school-select');
        select.innerHTML = '';
        window.SCHOOLS.forEach(school => {
            const opt = document.createElement('option');
            opt.value = school.id;
            opt.textContent = `${school.shortName} — ${school.name}`;
            select.appendChild(opt);
        });

        let savedId = null;
        try { savedId = localStorage.getItem(STORAGE_KEYS.activeSchool); } catch (_) { /* ignore */ }
        const initial = window.SCHOOLS.find(s => s.id === savedId) || window.SCHOOLS[0];
        applySchoolBranding(initial, { silent: true });

        select.addEventListener('change', () => {
            const next = window.SCHOOLS.find(s => s.id === select.value);
            if (!next || next.id === currentSchool.id) return;
            if (students.length > 0) {
                const proceed = confirm(
                    `Switch school to ${next.name}?\n\nYour currently loaded students on screen will stay loaded until you upload or load another class, while branding, comments, thresholds, and history switch to ${next.shortName}.`
                );
                if (!proceed) {
                    select.value = currentSchool.id;
                    return;
                }
            }
            applySchoolBranding(next);
        });
    }

    function updateThresholdLabels() {
        const s = getActiveSettings();
        document.getElementById('label-pass-cut').textContent = s.passThreshold;
        document.getElementById('label-weak-cut').textContent = s.weakPassThreshold;
        document.getElementById('label-fail-cut').textContent = s.weakPassThreshold;
    }

    // ---------- Toast & Modals ----------
    function showToast(message, type = 'info') {
        const toast = document.getElementById('toast-message');
        const colors = {
            success: '#198754',
            error: '#dc3545',
            warning: '#d97706',
            info: '#0d6efd'
        };

        if (toastTimer) clearTimeout(toastTimer);
        if (toastHideTimer) clearTimeout(toastHideTimer);

        toast.style.background = colors[type] || colors.info;
        toast.textContent = message;
        toast.classList.add('show');

        toastTimer = setTimeout(() => {
            toast.classList.remove('show');
        }, 3200);
    }

    function openModal(id) {
        const el = document.getElementById(id);
        if (el) el.classList.add('open');
    }

    function closeModal(id) {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.remove('open');
        if (id === 'popup-overlay') {
            destroyCharts();
            previewStudentIndex = -1;
        }
    }

    function closeAllModals() {
        document.querySelectorAll('.modal-overlay.open').forEach(el => el.classList.remove('open'));
        destroyCharts();
        previewStudentIndex = -1;
    }

    function destroyCharts() {
        activeCharts.forEach(c => {
            try { c.destroy(); } catch (_) { /* ignore */ }
        });
        activeCharts = [];
    }

    // ---------- Grading, Comments & Ranks ----------
    function calculateGradeAndRemark(totalScore) {
        if (totalScore >= 70) return { grade: 'A', remark: 'Excel' };
        if (totalScore >= 60) return { grade: 'B', remark: 'V.Good' };
        if (totalScore >= 50) return { grade: 'C', remark: 'Good' };
        if (totalScore >= 40) return { grade: 'D', remark: 'Fair' };
        return { grade: 'E', remark: 'Poor' };
    }

    function isPass(score, maxScore) {
        const { passThreshold } = getActiveSettings();
        return score >= maxScore * (passThreshold / 100);
    }

    function getScoreColor(passed) {
        return passed ? '#0d6efd' : '#dc3545';
    }

    function getClassTeacherComment(score) {
        const { passThreshold, weakPassThreshold } = getActiveSettings();
        if (score >= 70) return 'Excellent performance! Keep it up.';
        if (score >= 60) return 'Very good result. Maintain this standard.';
        if (score >= passThreshold) return 'Good effort. You can do even better next term.';
        if (score >= weakPassThreshold) return 'Fair performance. More effort is needed.';
        return 'Poor performance. You need to work much harder.';
    }

    function getHeadComment(score, termSession) {
        const { passThreshold, weakPassThreshold } = getActiveSettings();
        const isThird = normalizeLookupKey(termSession) === 'THIRD TERM';
        if (score >= passThreshold) {
            return {
                text: isThird
                    ? 'PASS, YOU ARE PROMOTED.'
                    : 'PASS, YOU HAVE DONE WELL AND YOU CAN DO BETTER.',
                color: '#0d6efd'
            };
        }
        if (score >= weakPassThreshold) {
            return {
                text: isThird
                    ? 'WEAK PASS, PROMOTED ON TRIAL.'
                    : 'WEAK PASS, WORK HARDER NEXT TERM.',
                color: '#d97706'
            };
        }
        return {
            text: isThird
                ? 'FAIL, REPEAT THE CLASS.'
                : 'FAIL, SIT UP AND WORK HARDER NEXT TERM.',
            color: '#dc3545'
        };
    }

    function getPositionSuffix(rank) {
        const n = Number(rank);
        if (!Number.isInteger(n) || n <= 0) return 'N/A';
        const mod100 = n % 100;
        if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
        const mod10 = n % 10;
        if (mod10 === 1) return `${n}st`;
        if (mod10 === 2) return `${n}nd`;
        if (mod10 === 3) return `${n}rd`;
        return `${n}th`;
    }

    // Standard competition ranking (1, 2, 2, 4) rounded to 2 decimals to match displayed numbers
    function assignPositionsWithTies(items, getValue, setPosition) {
        const sorted = [...items].sort((a, b) => round2(getValue(b)) - round2(getValue(a)));
        let position = 0;
        let lastValue = null;
        sorted.forEach((item, idx) => {
            const val = round2(getValue(item));
            if (lastValue === null || val !== lastValue) {
                position = idx + 1;
                lastValue = val;
            }
            setPosition(item, position);
        });
    }

    // ---------- Fuzzy Matching for Previous-Term Lookup ----------
    function levenshteinDistance(a, b) {
        const matrix = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
        for (let i = 0; i <= a.length; i++) matrix[i][0] = i;
        for (let j = 0; j <= b.length; j++) matrix[0][j] = j;
        for (let i = 1; i <= a.length; i++) {
            for (let j = 1; j <= b.length; j++) {
                const cost = a[i - 1] === b[j - 1] ? 0 : 1;
                matrix[i][j] = Math.min(
                    matrix[i - 1][j] + 1,
                    matrix[i][j - 1] + 1,
                    matrix[i - 1][j - 1] + cost
                );
            }
        }
        return matrix[a.length][b.length];
    }

    function calculateNameSimilarity(a, b) {
        const nameA = normalizeNameForMatching(a);
        const nameB = normalizeNameForMatching(b);
        if (!nameA || !nameB) return 0;
        if (nameA === nameB) return 1;
        const maxLength = Math.max(nameA.length, nameB.length);
        return maxLength === 0 ? 1 : 1 - levenshteinDistance(nameA, nameB) / maxLength;
    }

    function findBestStudentMatch(studentList, targetName, minSimilarity = 0.72) {
        if (!Array.isArray(studentList) || studentList.length === 0) return null;
        const normalizedTarget = normalizeNameForMatching(targetName);
        if (!normalizedTarget) return null;

        const exact = studentList.find(s => normalizeNameForMatching(s && s.name) === normalizedTarget);
        if (exact) return exact;

        let bestMatch = null;
        let bestScore = 0;
        studentList.forEach(student => {
            const sim = calculateNameSimilarity(student && student.name, targetName);
            if (sim > bestScore) {
                bestScore = sim;
                bestMatch = student;
            }
        });
        return bestScore >= minSimilarity ? bestMatch : null;
    }

    function recordNameCorrection(currentName, previousName) {
        const current = String(currentName || '').trim();
        const previous = String(previousName || '').trim();
        if (!current || !previous) return;
        const nCurr = normalizeNameForMatching(current);
        const nPrev = normalizeNameForMatching(previous);
        if (!nCurr || !nPrev || nCurr === nPrev) return;
        if (calculateNameSimilarity(current, previous) < 0.72) return;
        const exists = detectedNameCorrections.some(e => e.currentName === current && e.previousName === previous);
        if (!exists) detectedNameCorrections.push({ currentName: current, previousName: previous });
    }

    // ---------- History Storage (Scoped per School) ----------
    function getAllHistory() {
        const arr = safeStorageGet(STORAGE_KEYS.history, []);
        return Array.isArray(arr) ? arr : [];
    }

    function getSchoolHistory() {
        return getAllHistory().filter(entry => entry.schoolId === currentSchool.id);
    }

    function findTermEntry(className, session, term) {
        const normClass = normalizeLookupKey(className);
        const normSession = normalizeLookupKey(session);
        const normTerm = normalizeLookupKey(term);
        const schoolHist = getSchoolHistory();
        // Match same school + session + class + term; fallback to ignoring session only if older entry had none
        return [...schoolHist].reverse().find(e =>
            normalizeLookupKey(e.className) === normClass &&
            normalizeLookupKey(e.term) === normTerm &&
            (!e.session || normalizeLookupKey(e.session) === normSession)
        ) || null;
    }

    function computeStudentCumulative(student, ctx, settings) {
        const currentAvg = Number(student.average) || 0;
        const termIdx = TERM_ORDER.indexOf(normalizeLookupKey(ctx.termSession));
        if (termIdx <= 0) return round2(currentAvg);

        if (settings.cumulativeMode === 'legacy-running') {
            const prevTerm = TERM_ORDER[termIdx - 1];
            const prevEntry = findTermEntry(ctx.class1, ctx.session, prevTerm);
            if (!prevEntry) return round2(currentAvg);
            const prevStudent = findBestStudentMatch(prevEntry.students, student.name);
            if (!prevStudent) return round2(currentAvg);
            if (termIdx === 1) {
                return round2((Number(prevStudent.average) + currentAvg) / 2);
            }
            const prevCum = Number(prevStudent.cumulative);
            return Number.isFinite(prevCum) ? round2((prevCum + currentAvg) / 2) : round2(currentAvg);
        }

        // Equal-weight 3-term formula (recommended)
        if (termIdx === 1) {
            const t1Entry = findTermEntry(ctx.class1, ctx.session, 'FIRST TERM');
            const t1 = t1Entry ? findBestStudentMatch(t1Entry.students, student.name) : null;
            if (t1 && Number.isFinite(Number(t1.average))) {
                return round2((Number(t1.average) + currentAvg) / 2);
            }
            return round2(currentAvg);
        }

        const t1Entry = findTermEntry(ctx.class1, ctx.session, 'FIRST TERM');
        const t2Entry = findTermEntry(ctx.class1, ctx.session, 'SECOND TERM');
        const t1 = t1Entry ? findBestStudentMatch(t1Entry.students, student.name) : null;
        const t2 = t2Entry ? findBestStudentMatch(t2Entry.students, student.name) : null;

        const hasT1 = t1 && Number.isFinite(Number(t1.average));
        const hasT2 = t2 && Number.isFinite(Number(t2.average));
        const hasT2Cum = t2 && Number.isFinite(Number(t2.cumulative));

        if (hasT1 && hasT2) {
            return round2((Number(t1.average) + Number(t2.average) + currentAvg) / 3);
        }
        if (hasT2Cum && Math.abs(Number(t2.cumulative) - Number(t2.average)) > 0.001) {
            // Derive exact 3-term average from Term 2's 2-term cumulative
            return round2((Number(t2.cumulative) * 2 + currentAvg) / 3);
        }
        if (hasT2) {
            return round2((Number(t2.average) + currentAvg) / 2);
        }
        if (hasT1) {
            return round2((Number(t1.average) + currentAvg) / 2);
        }
        return round2(currentAvg);
    }

    function recomputeStudentScores(student) {
        student.subjects.forEach(subj => {
            subj.totalScore = round2(Number(subj.testScore) + Number(subj.examScore));
        });
        const total = student.subjects.reduce((acc, s) => acc + s.totalScore, 0);
        student.totalScore = round2(total);
        student.average = student.subjects.length ? round2(total / student.subjects.length) : 0;
    }

    function recomputeAllMetricsAndPositions() {
        if (!students.length) return;
        const ctx = getFormContext();
        const settings = getActiveSettings();

        // Collect all unique subject names across students
        const subjectNames = new Set();
        students.forEach(student => {
            recomputeStudentScores(student);
            student.cumulative = computeStudentCumulative(student, ctx, settings);
            student.subjects.forEach(s => subjectNames.add(s.subjectName));
        });

        // Assign per-subject positions using direct object references (no fuzzy collision!)
        subjectNames.forEach(subjectName => {
            const entries = [];
            students.forEach(student => {
                const subj = student.subjects.find(s => s.subjectName === subjectName);
                if (subj) entries.push(subj);
            });
            assignPositionsWithTies(entries, s => s.totalScore, (s, pos) => { s.position = pos; });
        });

        // Assign overall positions using tie-aware ranking on cumulative
        assignPositionsWithTies(students, s => s.cumulative, (s, pos) => { s.position = pos; });
    }

    function compareStudentsWithPreviousTerm(ctx) {
        detectedNameCorrections = [];
        const termIdx = TERM_ORDER.indexOf(normalizeLookupKey(ctx.termSession));
        if (termIdx <= 0) return;

        const prevEntry = findTermEntry(ctx.class1, ctx.session, TERM_ORDER[termIdx - 1]);
        if (!prevEntry || !Array.isArray(prevEntry.students)) return;

        prevEntry.students.forEach(prevStudent => {
            const match = findBestStudentMatch(students, prevStudent.name, 0.72);
            if (match && normalizeNameForMatching(match.name) !== normalizeNameForMatching(prevStudent.name)) {
                recordNameCorrection(match.name, prevStudent.name);
            }
        });

        if (detectedNameCorrections.length) {
            showNameCorrectionModal();
        }
    }

    function saveResultsToHistory(options = {}) {
        if (!students.length) {
            showToast('No students loaded to save.', 'warning');
            return;
        }
        recomputeAllMetricsAndPositions();
        const ctx = getFormContext();
        const allHistory = getAllHistory();

        const existingIndex = allHistory.findIndex(e =>
            e.schoolId === currentSchool.id &&
            normalizeLookupKey(e.className) === normalizeLookupKey(ctx.class1) &&
            normalizeLookupKey(e.term) === normalizeLookupKey(ctx.termSession) &&
            normalizeLookupKey(e.session || '') === normalizeLookupKey(ctx.session)
        );

        const entry = {
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            schoolId: currentSchool.id,
            session: ctx.session,
            className: ctx.class1,
            term: ctx.termSession,
            timestamp: new Date().toLocaleString(),
            students: JSON.parse(JSON.stringify(students))
        };

        if (existingIndex !== -1 && !options.forceNew) {
            const overwrite = confirm(
                `A saved entry already exists for:\n${currentSchool.shortName} — ${ctx.class1} (${ctx.termSession}, ${ctx.session})\n\nClick OK to OVERWRITE it, or Cancel to keep the old copy.`
            );
            if (overwrite) {
                allHistory[existingIndex] = entry;
            } else {
                const saveCopy = confirm('Save as a separate duplicate copy instead?');
                if (!saveCopy) {
                    showToast('History save skipped.', 'info');
                    return;
                }
                allHistory.push(entry);
            }
        } else {
            allHistory.push(entry);
        }

        if (safeStorageSet(STORAGE_KEYS.history, allHistory)) {
            showToast(`Saved ${ctx.class1} (${ctx.termSession}, ${ctx.session}) to ${currentSchool.shortName} history.`, 'success');
            if (document.getElementById('history-list').style.display !== 'none') {
                loadHistory();
            }
        }
    }

    function loadHistory() {
        const listEl = document.getElementById('history-list');
        listEl.style.display = 'block';
        listEl.innerHTML = '';

        const all = getAllHistory();
        const items = all
            .map((entry, globalIndex) => ({ entry, globalIndex }))
            .filter(item => item.entry.schoolId === currentSchool.id)
            .reverse();

        if (!items.length) {
            listEl.innerHTML = `<li class="empty-state">No saved result history for ${escapeHtml(currentSchool.shortName)} yet.</li>`;
            return;
        }

        items.forEach(({ entry, globalIndex }) => {
            const li = document.createElement('li');
            li.className = 'history-item';

            const info = document.createElement('div');
            const title = document.createElement('strong');
            title.textContent = `${entry.className} — ${entry.term} (${entry.session || 'Legacy'})`;
            const meta = document.createElement('div');
            meta.className = 'student-meta';
            meta.textContent = `${entry.students.length} students • Saved ${entry.timestamp}`;
            info.appendChild(title);
            info.appendChild(meta);

            const actions = document.createElement('div');
            actions.className = 'student-actions';

            const loadBtn = document.createElement('button');
            loadBtn.className = 'btn-sm';
            loadBtn.textContent = 'Load';
            loadBtn.addEventListener('click', () => loadHistoryEntry(globalIndex));

            const delBtn = document.createElement('button');
            delBtn.className = 'btn-danger btn-sm';
            delBtn.textContent = 'Delete';
            delBtn.addEventListener('click', () => deleteHistoryEntry(globalIndex));

            actions.appendChild(loadBtn);
            actions.appendChild(delBtn);

            li.appendChild(info);
            li.appendChild(actions);
            listEl.appendChild(li);
        });
    }

    function loadHistoryEntry(globalIndex) {
        const all = getAllHistory();
        const entry = all[globalIndex];
        if (!entry) return;

        students = JSON.parse(JSON.stringify(entry.students || []));
        if (entry.session) document.getElementById('sessionYear').value = entry.session;
        if (entry.className) document.getElementById('class1').value = entry.className;
        if (entry.term) document.getElementById('termSession').value = normalizeLookupKey(entry.term);

        lastBoostSnapshot = null;
        document.getElementById('btn-undo-boost').disabled = true;

        recomputeAllMetricsAndPositions();
        showStudentPanel();
        updateStudentList();
        showToast(`Loaded ${entry.className} (${entry.term}) — ${students.length} students.`, 'success');
    }

    function deleteHistoryEntry(globalIndex) {
        const all = getAllHistory();
        const entry = all[globalIndex];
        if (!entry) return;
        if (!confirm(`Delete saved entry for ${entry.className} (${entry.term})?`)) return;
        all.splice(globalIndex, 1);
        if (safeStorageSet(STORAGE_KEYS.history, all)) {
            loadHistory();
            showToast('History entry deleted.', 'success');
        }
    }

    function clearSchoolHistory() {
        const count = getSchoolHistory().length;
        if (!count) {
            showToast(`No history to clear for ${currentSchool.shortName}.`, 'info');
            return;
        }
        if (!confirm(`Delete all ${count} saved history entries for ${currentSchool.name}? Other schools will not be affected.`)) return;
        const remaining = getAllHistory().filter(e => e.schoolId !== currentSchool.id);
        if (safeStorageSet(STORAGE_KEYS.history, remaining)) {
            loadHistory();
            showToast(`Cleared history for ${currentSchool.shortName}.`, 'success');
        }
    }

    function exportHistoryBackup() {
        const all = getAllHistory();
        const payload = JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), history: all }, null, 2);
        const blob = new Blob([payload], { type: 'application/json;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `Result_History_Backup_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        showToast(`Exported backup with ${all.length} entries.`, 'success');
    }

    function importHistoryBackup(event) {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (!file) return;
        const reader = new FileReader();
        reader.onload = e => {
            try {
                const parsed = JSON.parse(e.target.result);
                const incoming = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.history) ? parsed.history : null);
                if (!incoming) throw new Error('Invalid backup format.');

                const current = getAllHistory();
                const existingIds = new Set(current.map(x => x.id).filter(Boolean));
                let added = 0;
                incoming.forEach(entry => {
                    if (!entry || !Array.isArray(entry.students)) return;
                    if (!entry.schoolId) entry.schoolId = currentSchool.id;
                    if (!entry.id) entry.id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
                    if (!existingIds.has(entry.id)) {
                        current.push(entry);
                        existingIds.add(entry.id);
                        added++;
                    }
                });
                if (safeStorageSet(STORAGE_KEYS.history, current)) {
                    loadHistory();
                    showToast(`Restored ${added} history entries from backup.`, 'success');
                }
            } catch (err) {
                showToast(`Failed to import backup: ${err.message}`, 'error');
            }
        };
        reader.readAsText(file);
    }

    function updateLegacyImportVisibility() {
        const legacy = safeStorageGet(STORAGE_KEYS.legacyHistory, []);
        const btn = document.getElementById('btn-import-legacy');
        btn.style.display = Array.isArray(legacy) && legacy.length > 0 ? 'inline-block' : 'none';
    }

    function importLegacyHistory() {
        const legacy = safeStorageGet(STORAGE_KEYS.legacyHistory, []);
        if (!Array.isArray(legacy) || !legacy.length) return;
        if (!confirm(`Import ${legacy.length} legacy history entries into ${currentSchool.name}?`)) return;
        const all = getAllHistory();
        legacy.forEach(e => {
            if (!e || !Array.isArray(e.students)) return;
            all.push({
                id: `legacy_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                schoolId: currentSchool.id,
                session: e.session || getDefaultSession(),
                className: e.className || 'Unnamed Class',
                term: normalizeLookupKey(e.term || 'FIRST TERM'),
                timestamp: e.timestamp || new Date().toLocaleString(),
                students: e.students
            });
        });
        if (safeStorageSet(STORAGE_KEYS.history, all)) {
            loadHistory();
            showToast(`Imported ${legacy.length} legacy entries into ${currentSchool.shortName}.`, 'success');
        }
    }

    // ---------- Excel Import & Strict Validation ----------
    function buildHeaderToColumnLetter(sheet) {
        const map = Object.create(null);
        if (!sheet || !sheet['!ref']) return map;
        const range = XLSX.utils.decode_range(sheet['!ref']);
        const headerRow = range.s.r;
        for (let c = range.s.c; c <= range.e.c; c++) {
            const addr = XLSX.utils.encode_cell({ r: headerRow, c });
            const cell = sheet[addr];
            if (cell && cell.v != null && String(cell.v).trim() !== '') {
                map[String(cell.v).trim()] = XLSX.utils.encode_col(c);
            }
        }
        return map;
    }

    function formatColumnRef(headerName, colLetterMap) {
        if (!headerName) return '';
        const letter = colLetterMap[headerName];
        return letter ? `Column "${headerName}" (Excel col ${letter})` : `Column "${headerName}"`;
    }

    function handleExcelUpload(event) {
        const inputEl = event.target;
        const file = inputEl.files && inputEl.files[0];
        if (!file) {
            showToast('No file selected.', 'warning');
            return;
        }

        const reader = new FileReader();
        reader.onerror = () => {
            showUploadErrorModal(['Could not read the file. If it is open in Excel, close it and try again.']);
            showToast('File read failed.', 'error');
            inputEl.value = '';
        };

        reader.onload = e => {
            try {
                const data = new Uint8Array(e.target.result);
                const workbook = XLSX.read(data, { type: 'array' });
                if (!workbook.SheetNames || !workbook.SheetNames.length) {
                    showUploadErrorModal(['This Excel workbook has no sheets.']);
                    return;
                }

                if (workbook.SheetNames.length > 1) {
                    pendingWorkbook = workbook;
                    const select = document.getElementById('sheet-picker-select');
                    select.innerHTML = '';
                    workbook.SheetNames.forEach(name => {
                        const opt = document.createElement('option');
                        opt.value = name;
                        opt.textContent = name;
                        select.appendChild(opt);
                    });
                    openModal('sheet-picker-overlay');
                } else {
                    processWorksheet(workbook, workbook.SheetNames[0]);
                }
            } catch (err) {
                showUploadErrorModal([`Could not open Excel file: ${err.message || err}. Save as .xlsx and try again.`]);
                showToast('Invalid or corrupted Excel file.', 'error');
            } finally {
                // Always reset so re-uploading the same fixed file triggers change again
                inputEl.value = '';
            }
        };

        reader.readAsArrayBuffer(file);
    }

    function parseSubjectHeader(rawKey) {
        const key = String(rawKey || '').trim();
        const match = key.match(/^(.*?)\s*[-–]?\s*(test|exam)\s*$/i);
        if (!match) return null;
        const subjectName = match[1].trim();
        if (!subjectName) return null;
        return {
            subjectName,
            type: match[2].toLowerCase() === 'test' ? 'test' : 'exam',
            rawKey: key
        };
    }

    function processWorksheet(workbook, sheetName) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) {
            showUploadErrorModal([`Sheet "${sheetName}" could not be read.`]);
            return;
        }

        const colLetterMap = buildHeaderToColumnLetter(sheet);
        const headerRowIndex = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']).s.r : 0;
        const sheetData = XLSX.utils.sheet_to_json(sheet, { defval: '' });

        if (!sheetData || !sheetData.length) {
            showUploadErrorModal([
                `Sheet "${sheetName}" has no data rows. Ensure row 1 has headers ("Student Name", "Gender", and "<Subject> Test" / "<Subject> Exam").`
            ]);
            return;
        }

        const headers = Object.keys(sheetData[0] || {});
        const nameKey = headers.find(h => h.trim().toLowerCase() === 'student name');
        const genderKey = headers.find(h => h.trim().toLowerCase() === 'gender');
        if (!nameKey || !genderKey) {
            showUploadErrorModal([
                !nameKey ? 'Missing required header column "Student Name".' : null,
                !genderKey ? 'Missing required header column "Gender".' : null
            ].filter(Boolean));
            return;
        }

        const errorMessages = [];
        const parsedStudents = [];

        sheetData.forEach((row, index) => {
            const excelRow = headerRowIndex + index + 2;
            const rawName = row[nameKey];
            const rawGender = row[genderKey];
            const studentName = String(rawName ?? '').trim();
            const studentGender = String(rawGender ?? '').trim().toUpperCase();

            // Skip completely blank trailing rows
            const allEmpty = Object.values(row).every(v => String(v ?? '').trim() === '');
            if (allEmpty) return;

            let rowHasError = false;
            if (!studentName) {
                errorMessages.push(`Row ${excelRow}, ${formatColumnRef(nameKey, colLetterMap)}: Student Name is missing or empty.`);
                rowHasError = true;
            }
            if (!studentGender) {
                errorMessages.push(`Row ${excelRow}, ${formatColumnRef(genderKey, colLetterMap)}: Gender is missing or empty.`);
                rowHasError = true;
            }
            if (rowHasError) return;

            const subjectsMap = new Map();
            Object.keys(row).forEach(key => {
                if (key === nameKey || key === genderKey) return;
                const parsedHeader = parseSubjectHeader(key);
                if (!parsedHeader) return;

                if (!subjectsMap.has(parsedHeader.subjectName)) {
                    subjectsMap.set(parsedHeader.subjectName, {
                        testScore: null,
                        examScore: null,
                        testKey: `${parsedHeader.subjectName} Test`,
                        examKey: `${parsedHeader.subjectName} Exam`
                    });
                }

                const entry = subjectsMap.get(parsedHeader.subjectName);
                if (parsedHeader.type === 'test') entry.testKey = parsedHeader.rawKey;
                else entry.examKey = parsedHeader.rawKey;

                const rawScore = row[key];
                const cleaned = String(rawScore ?? '').trim();
                if (cleaned === '') return;

                const num = Number(cleaned);
                if (!Number.isFinite(num)) {
                    errorMessages.push(`Row ${excelRow}, ${formatColumnRef(parsedHeader.rawKey, colLetterMap)}: invalid number "${rawScore}".`);
                    rowHasError = true;
                    return;
                }

                if (parsedHeader.type === 'test') entry.testScore = num;
                else entry.examScore = num;
            });

            const studentSubjects = [];
            let totalScore = 0;
            subjectsMap.forEach((scores, subjectName) => {
                let subjBad = false;
                if (scores.testScore === null || scores.testScore < 0 || scores.testScore > 30) {
                    errorMessages.push(
                        `Row ${excelRow}, ${formatColumnRef(scores.testKey, colLetterMap)}: Test score must be 0–30.` +
                        (scores.testScore === null ? ' Cell is empty.' : ` Found: ${scores.testScore}.`)
                    );
                    subjBad = true;
                    rowHasError = true;
                }
                if (scores.examScore === null || scores.examScore < 0 || scores.examScore > 70) {
                    errorMessages.push(
                        `Row ${excelRow}, ${formatColumnRef(scores.examKey, colLetterMap)}: Exam score must be 0–70.` +
                        (scores.examScore === null ? ' Cell is empty.' : ` Found: ${scores.examScore}.`)
                    );
                    subjBad = true;
                    rowHasError = true;
                }
                if (!subjBad) {
                    const t = round2(scores.testScore + scores.examScore);
                    totalScore += t;
                    studentSubjects.push({
                        subjectName,
                        testScore: scores.testScore,
                        examScore: scores.examScore,
                        totalScore: t
                    });
                }
            });

            if (!studentSubjects.length && !rowHasError) {
                errorMessages.push(`Row ${excelRow}: No subject score columns found (expected "<Subject> Test" and "<Subject> Exam").`);
                rowHasError = true;
            }

            if (!rowHasError) {
                parsedStudents.push({
                    name: studentName,
                    gender: studentGender,
                    subjects: studentSubjects,
                    totalScore: round2(totalScore),
                    average: round2(totalScore / studentSubjects.length),
                    cumulative: round2(totalScore / studentSubjects.length),
                    affective: {},
                    psychomotor: {},
                    teacherComment: '',
                    headComment: ''
                });
            }
        });

        if (errorMessages.length > 0) {
            showUploadErrorModal(errorMessages);
            showToast(`${errorMessages.length} issue(s) found — previous class preserved.`, 'error');
            return;
        }

        if (!parsedStudents.length) {
            showUploadErrorModal([`No student rows found in sheet "${sheetName}".`]);
            return;
        }

        // Auto-fill class name from sheet tab if multi-sheet or class input blank
        const classInput = document.getElementById('class1');
        if (!classInput.value.trim() || classInput.value.trim() === lastAutoFilledSheetName) {
            if (workbook.SheetNames.length > 1 || !classInput.value.trim()) {
                classInput.value = sheetName;
                lastAutoFilledSheetName = sheetName;
            }
        }

        // Replace students ONLY after full validation succeeds
        students = parsedStudents;
        lastBoostSnapshot = null;
        document.getElementById('btn-undo-boost').disabled = true;

        const ctx = getFormContext();
        compareStudentsWithPreviousTerm(ctx);
        recomputeAllMetricsAndPositions();
        showStudentPanel();
        updateStudentList();
        saveResultsToHistory();

        showToast(`Loaded ${students.length} students (${students[0].subjects.length} subjects) from "${sheetName}".`, 'success');
    }

    function showUploadErrorModal(errors) {
        const listEl = document.getElementById('upload-error-list');
        const items = (errors || []).map((msg, i) =>
            `<li style="margin-bottom:8px;"><strong>${i + 1}.</strong> ${escapeHtml(msg)}</li>`
        ).join('');
        listEl.innerHTML = `<ol style="margin:0; padding-left:1.3rem;">${items}</ol>`;
        openModal('upload-error-overlay');
    }

    function showNameCorrectionModal() {
        const listEl = document.getElementById('name-correction-list');
        if (!detectedNameCorrections.length) {
            listEl.innerHTML = '<p class="empty-state">No name corrections were needed.</p>';
        } else {
            const items = detectedNameCorrections.map(e =>
                `<li style="margin-bottom:6px;">${escapeHtml(e.currentName)} → <strong>${escapeHtml(e.previousName)}</strong></li>`
            ).join('');
            listEl.innerHTML = `<ul style="margin:0; padding-left:1.25rem;">${items}</ul>`;
        }
        openModal('name-correction-overlay');
    }

    // ---------- Student List UI ----------
    function showStudentPanel() {
        document.getElementById('student-list-container').style.display = 'block';
        document.getElementById('btn-save-history').disabled = students.length === 0;
    }

    function animateCount(id, to) {
        const el = document.getElementById(id);
        if (!el) return;
        if (countAnimationTimers[id]) clearInterval(countAnimationTimers[id]);
        let from = parseInt(el.textContent, 10) || 0;
        if (from === to) return;
        const diff = Math.abs(to - from);
        const stepSize = Math.max(1, Math.ceil(diff / 15));
        const dir = to > from ? 1 : -1;
        countAnimationTimers[id] = setInterval(() => {
            from += dir * stepSize;
            if ((dir > 0 && from >= to) || (dir < 0 && from <= to)) {
                from = to;
                clearInterval(countAnimationTimers[id]);
                delete countAnimationTimers[id];
            }
            el.textContent = from;
        }, 20);
    }

    function updatePassFailCounts() {
        const { passThreshold, weakPassThreshold } = getActiveSettings();
        const passed = students.filter(s => s.cumulative >= passThreshold).length;
        const weak = students.filter(s => s.cumulative >= weakPassThreshold && s.cumulative < passThreshold).length;
        const failed = students.filter(s => s.cumulative < weakPassThreshold).length;
        animateCount('count-total', students.length);
        animateCount('count-pass', passed);
        animateCount('count-weak', weak);
        animateCount('count-fail', failed);
    }

    function updateStudentList() {
        recomputeAllMetricsAndPositions();
        const list = document.getElementById('student-list');
        const filter = (document.getElementById('student-search').value || '').trim().toLowerCase();
        const ctx = getFormContext();
        document.getElementById('active-class-label').textContent = `${ctx.class1} • ${ctx.termSession}`;
        document.getElementById('btn-save-history').disabled = students.length === 0;

        list.innerHTML = '';

        const indexed = students
            .map((student, index) => ({ student, index }))
            .filter(({ student }) => !filter || student.name.toLowerCase().includes(filter));

        if (!indexed.length) {
            list.innerHTML = `<li class="empty-state">${students.length ? 'No students match your search.' : 'No students loaded.'}</li>`;
            updatePassFailCounts();
            return;
        }

        indexed.forEach(({ student, index }) => {
            const li = document.createElement('li');
            li.className = 'student-row';

            const info = document.createElement('div');
            info.className = 'student-info';
            const nameSpan = document.createElement('span');
            nameSpan.className = 'student-name';
            nameSpan.textContent = `${index + 1}. ${student.name}`;
            const metaSpan = document.createElement('span');
            metaSpan.className = 'student-meta';
            metaSpan.textContent = `${student.gender} • Avg: ${student.average.toFixed(2)}% • Cum: ${student.cumulative.toFixed(2)}% • Pos: ${getPositionSuffix(student.position)}`;
            info.appendChild(nameSpan);
            info.appendChild(metaSpan);

            const actions = document.createElement('div');
            actions.className = 'student-actions';

            const viewBtn = document.createElement('button');
            viewBtn.className = 'btn-sm';
            viewBtn.textContent = 'View';
            viewBtn.addEventListener('click', () => viewStudentResult(index));

            const editBtn = document.createElement('button');
            editBtn.className = 'btn-outline btn-sm';
            editBtn.textContent = 'Edit';
            editBtn.addEventListener('click', () => openEditStudentModal(index));

            const pdfBtn = document.createElement('button');
            pdfBtn.className = 'btn-info btn-sm';
            pdfBtn.textContent = 'PDF';
            pdfBtn.addEventListener('click', () => generateSingleStudentPDF(index));

            const delBtn = document.createElement('button');
            delBtn.className = 'btn-danger btn-sm';
            delBtn.textContent = 'Delete';
            delBtn.addEventListener('click', () => deleteStudent(index));

            actions.appendChild(viewBtn);
            actions.appendChild(editBtn);
            actions.appendChild(pdfBtn);
            actions.appendChild(delBtn);

            li.appendChild(info);
            li.appendChild(actions);
            list.appendChild(li);
        });

        updatePassFailCounts();
    }

    function deleteStudent(index) {
        const student = students[index];
        if (!student) return;
        if (!confirm(`Remove "${student.name}" from the current class list?`)) return;
        students.splice(index, 1);
        updateStudentList();
        showToast(`Removed ${student.name}.`, 'info');
    }

    // ---------- Single Unified Report Card Template ----------
    function buildDomainTableHTML(title, subtitle, colHeader, items, ratingsObj) {
        const rows = items.map(item => {
            const selected = (ratingsObj && ratingsObj[item]) || '';
            const cells = ['A', 'B', 'C', 'D', 'E'].map(letter =>
                `<td><span class="report-checkbox">${selected === letter ? '✓' : ''}</span></td>`
            ).join('');
            return `<tr><td>${escapeHtml(item)}</td>${cells}</tr>`;
        }).join('');

        return `
            <div class="report-domain-box">
                <h4 class="report-domain-heading">${escapeHtml(title)}</h4>
                <p class="report-domain-sub">${escapeHtml(subtitle)}</p>
                <table class="report-table">
                    <thead>
                        <tr>
                            <th>${escapeHtml(colHeader)}</th>
                            <th>A</th><th>B</th><th>C</th><th>D</th><th>E</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        `;
    }

    function buildStudentReportHTML(student, ctx) {
        const school = currentSchool;
        const autoTeacher = getClassTeacherComment(student.cumulative);
        const teacherComment = (student.teacherComment && student.teacherComment.trim()) || autoTeacher;
        const autoHead = getHeadComment(student.cumulative, ctx.termSession);
        const headCommentText = (student.headComment && student.headComment.trim()) || autoHead.text;

        const subjectRows = student.subjects.map(subject => {
            const { grade, remark } = calculateGradeAndRemark(subject.totalScore);
            const testColor = getScoreColor(isPass(subject.testScore, 30));
            const examColor = getScoreColor(isPass(subject.examScore, 70));
            const totalColor = getScoreColor(isPass(subject.totalScore, 100));
            const gradeColor = getScoreColor(['A', 'B', 'C'].includes(grade));
            return `
                <tr>
                    <td>${escapeHtml(subject.subjectName)}</td>
                    <td style="color:${testColor};">${subject.testScore}</td>
                    <td style="color:${examColor};">${subject.examScore}</td>
                    <td style="color:${totalColor};">${subject.totalScore}</td>
                    <td style="color:${gradeColor};">${grade}</td>
                    <td style="color:${totalColor};">${remark}</td>
                    <td>${getPositionSuffix(subject.position)}</td>
                </tr>
            `;
        }).join('');

        return `
            <div class="report-card">
                <div class="report-watermark" style="background-image:url('${escapeAttr(school.logo)}');"></div>
                <div class="report-inner">
                    <div class="report-header">
                        <img class="report-logo" src="${escapeAttr(school.logo)}" alt="Logo">
                        <div class="report-header-text">
                            <h1 class="report-diocese">${escapeHtml(school.diocese)}</h1>
                            <h2 class="report-school-name">${escapeHtml(school.name)}</h2>
                            <p class="report-address">${escapeHtml(school.address)}</p>
                            <p class="report-title">${escapeHtml(school.reportTitle)}</p>
                        </div>
                    </div>

                    <div class="report-meta">
                        <div class="report-meta-row">
                            <span>NAME: ${escapeHtml(student.name.toUpperCase())}</span>
                            <span>GENDER: ${escapeHtml(student.gender)}</span>
                            <span>CLASS: ${escapeHtml(ctx.class1)}</span>
                            <span>TERM: ${escapeHtml(ctx.termSession)}</span>
                        </div>
                        <div class="report-meta-row">
                            <span>SESSION: ${escapeHtml(ctx.session)}</span>
                            <span>AVERAGE: ${student.average.toFixed(2)}%</span>
                            <span>CUMULATIVE: ${student.cumulative.toFixed(2)}%</span>
                            <span>POSITION: ${getPositionSuffix(student.position)}</span>
                            <span>NO. IN CLASS: ${students.length}</span>
                        </div>
                        <div class="report-meta-row">
                            <span>NO. OF SUBJECTS: ${student.subjects.length}</span>
                            <span>VACATION DATE: ${escapeHtml(ctx.vacationDate)}</span>
                            <span>RESUMPTION DATE: ${escapeHtml(ctx.resumptionDate)}</span>
                        </div>
                    </div>

                    <div class="report-body-grid">
                        <div class="report-scores-col">
                            <table class="report-table">
                                <thead>
                                    <tr>
                                        <th>Subject</th>
                                        <th>C.A</th>
                                        <th>Exam</th>
                                        <th>Total</th>
                                        <th>Grade</th>
                                        <th>Remark</th>
                                        <th>Pos.</th>
                                    </tr>
                                </thead>
                                <tbody>${subjectRows}</tbody>
                            </table>
                            <p class="report-overall">Overall Score: ${student.totalScore}</p>
                            <div class="report-grade-key">
                                <strong>Grade Allocation:</strong>
                                70–100 = A (Excel) | 60–69 = B (V.Good) | 50–59 = C (Good) | 40–49 = D (Fair) | 0–39 = E (Poor)
                            </div>
                        </div>

                        <div class="report-domains-col">
                            ${buildDomainTableHTML(
                                'AFFECTIVE DOMAIN',
                                '(Values, Attitude, Interests & Character)',
                                'Values',
                                school.domains.affective,
                                student.affective
                            )}
                            ${buildDomainTableHTML(
                                'PSYCHOMOTOR DOMAIN',
                                '(Manual and Physical Skills)',
                                'Activities',
                                school.domains.psychomotor,
                                student.psychomotor
                            )}
                        </div>
                    </div>

                    <div class="report-comments">
                        <p>Class Teacher's Comment: <span style="font-weight:600;">${escapeHtml(teacherComment)}</span></p>
                        <p>${escapeHtml(school.headTitle)}'s Comment:
                            <span class="report-head-comment" style="color:${autoHead.color};">${escapeHtml(headCommentText)}</span>
                        </p>
                    </div>

                    <div class="report-signature-row">
                        <div class="report-signature-block">
                            <img src="${escapeAttr(school.signature)}" alt="${escapeAttr(school.headTitle)} Signature">
                            <p>${escapeHtml(school.headTitle)}'s Signature &amp; Date</p>
                        </div>
                    </div>

                    <div class="report-footer">${escapeHtml(school.footer)}</div>
                </div>
            </div>
        `;
    }

    // ---------- Preview & PDF Rendering ----------
    function viewStudentResult(index) {
        recomputeAllMetricsAndPositions();
        const student = students[index];
        if (!student) return;
        previewStudentIndex = index;
        const ctx = getFormContext();

        destroyCharts();
        document.getElementById('popup-title').textContent = `${student.name} — Result Preview`;
        document.getElementById('popup-body').innerHTML = buildStudentReportHTML(student, ctx);
        document.getElementById('btn-popup-pdf').style.display = 'inline-block';
        document.getElementById('btn-popup-edit').style.display = 'inline-block';
        openModal('popup-overlay');
    }

    async function waitForImages(container) {
        const imgs = Array.from(container.querySelectorAll('img'));
        await Promise.all(imgs.map(img => {
            if (img.complete && img.naturalWidth > 0) return Promise.resolve();
            return new Promise(resolve => {
                img.addEventListener('load', resolve, { once: true });
                img.addEventListener('error', resolve, { once: true });
                setTimeout(resolve, 1500);
            });
        }));
    }

    async function renderStudentToCanvas(student, ctx) {
        const target = document.getElementById('popup-container1');
        const content = document.getElementById('popup-content');
        content.innerHTML = buildStudentReportHTML(student, ctx);
        await waitForImages(target);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return html2canvas(target, {
            scale: 2,
            useCORS: true,
            backgroundColor: '#ffffff',
            logging: false
        });
    }

    function addCanvasToA4Pdf(pdf, canvas, isFirstPage, quality) {
        const pdfWidth = pdf.internal.pageSize.getWidth();
        const pdfHeight = pdf.internal.pageSize.getHeight();
        const margin = 5;
        const availW = pdfWidth - margin * 2;
        const availH = pdfHeight - margin * 2;

        const aspect = canvas.height / canvas.width;
        let imgW = availW;
        let imgH = imgW * aspect;
        if (imgH > availH) {
            imgH = availH;
            imgW = imgH / aspect;
        }
        const x = (pdfWidth - imgW) / 2;
        const y = margin;

        if (!isFirstPage) pdf.addPage();
        const imgData = canvas.toDataURL('image/jpeg', quality);
        pdf.addImage(imgData, 'JPEG', x, y, imgW, imgH, undefined, 'FAST');
    }

    function showLoader(text, pct) {
        const overlay = document.getElementById('loadingOverlay');
        overlay.classList.add('open');
        document.getElementById('loadingText').textContent = text;
        document.getElementById('progressFill').style.width = `${pct}%`;
        document.getElementById('progressText').textContent = `${Math.round(pct)}%`;
    }

    function hideLoader() {
        document.getElementById('loadingOverlay').classList.remove('open');
    }

    async function generateSingleStudentPDF(index) {
        recomputeAllMetricsAndPositions();
        const student = students[index];
        if (!student) return;
        const ctx = getFormContext();
        const { pdfQuality } = getActiveSettings();

        showLoader(`Generating PDF for ${student.name}...`, 40);
        try {
            const canvas = await renderStudentToCanvas(student, ctx);
            const { jsPDF } = window.jspdf;
            const pdf = new jsPDF('p', 'mm', 'a4');
            addCanvasToA4Pdf(pdf, canvas, true, pdfQuality);
            const fileName = `${sanitizeFileName(student.name)}_${sanitizeFileName(ctx.termSession)}_Result.pdf`;
            pdf.save(fileName);
            showToast(`Downloaded PDF for ${student.name}.`, 'success');
        } catch (err) {
            console.error(err);
            showToast(`PDF generation failed: ${err.message || err}`, 'error');
        } finally {
            hideLoader();
        }
    }

    async function generateAllResultsCombinedPDF() {
        if (!students.length) {
            showToast('No students loaded.', 'warning');
            return;
        }
        recomputeAllMetricsAndPositions();
        const ctx = getFormContext();
        const { pdfQuality } = getActiveSettings();
        const ranked = [...students].sort((a, b) => (a.position || 9999) - (b.position || 9999));

        showLoader('Preparing combined PDF...', 0);
        try {
            const { jsPDF } = window.jspdf;
            const pdf = new jsPDF('p', 'mm', 'a4');

            for (let i = 0; i < ranked.length; i++) {
                const student = ranked[i];
                const pct = ((i + 1) / ranked.length) * 100;
                showLoader(`Generating ${i + 1} of ${ranked.length}: ${student.name}`, pct);
                const canvas = await renderStudentToCanvas(student, ctx);
                addCanvasToA4Pdf(pdf, canvas, i === 0, pdfQuality);
            }

            const fileName = `${sanitizeFileName(currentSchool.shortName)}_${sanitizeFileName(ctx.class1)}_${sanitizeFileName(ctx.termSession)}_${sanitizeFileName(ctx.session)}_All_Results.pdf`;
            pdf.save(fileName);
            showToast(`Downloaded combined PDF for ${ranked.length} students!`, 'success');
        } catch (err) {
            console.error(err);
            showToast(`Bulk PDF failed: ${err.message || err}`, 'error');
        } finally {
            hideLoader();
        }
    }

    async function generateAllResultsZip() {
        if (!students.length) {
            showToast('No students loaded.', 'warning');
            return;
        }
        if (typeof window.JSZip === 'undefined' || typeof window.saveAs === 'undefined') {
            showToast('JSZip or FileSaver library missing.', 'error');
            return;
        }
        recomputeAllMetricsAndPositions();
        const ctx = getFormContext();
        const { pdfQuality } = getActiveSettings();
        const ranked = [...students].sort((a, b) => (a.position || 9999) - (b.position || 9999));
        const zip = new window.JSZip();
        const usedNames = new Map();

        showLoader('Preparing ZIP of individual PDFs...', 0);
        try {
            const { jsPDF } = window.jspdf;
            for (let i = 0; i < ranked.length; i++) {
                const student = ranked[i];
                const pct = ((i + 1) / ranked.length) * 95;
                showLoader(`Building PDF ${i + 1} of ${ranked.length}: ${student.name}`, pct);
                const canvas = await renderStudentToCanvas(student, ctx);
                const pdf = new jsPDF('p', 'mm', 'a4');
                addCanvasToA4Pdf(pdf, canvas, true, pdfQuality);

                let base = `${String(student.position || i + 1).padStart(2, '0')}_${sanitizeFileName(student.name)}`;
                const seen = usedNames.get(base) || 0;
                usedNames.set(base, seen + 1);
                if (seen > 0) base += `_${seen + 1}`;

                zip.file(`${base}.pdf`, pdf.output('arraybuffer'));
            }

            showLoader('Compressing ZIP archive...', 98);
            const blob = await zip.generateAsync({ type: 'blob' });
            const zipName = `${sanitizeFileName(currentSchool.shortName)}_${sanitizeFileName(ctx.class1)}_${sanitizeFileName(ctx.termSession)}_Individual_PDFs.zip`;
            window.saveAs(blob, zipName);
            showToast(`Exported ${ranked.length} individual PDFs as ZIP!`, 'success');
        } catch (err) {
            console.error(err);
            showToast(`ZIP export failed: ${err.message || err}`, 'error');
        } finally {
            hideLoader();
        }
    }

    // ---------- Edit / Add Student ----------
    function renderDomainEditors(containerId, items, existingRatings, prefix) {
        const container = document.getElementById(containerId);
        container.innerHTML = '';
        items.forEach(item => {
            const row = document.createElement('div');
            row.className = 'domain-editor-row';
            const label = document.createElement('span');
            label.textContent = item;
            const select = document.createElement('select');
            select.dataset.domainPrefix = prefix;
            select.dataset.domainName = item;
            RATING_GRADES.forEach(g => {
                const opt = document.createElement('option');
                opt.value = g;
                opt.textContent = g || '—';
                select.appendChild(opt);
            });
            select.value = (existingRatings && existingRatings[item]) || '';
            row.appendChild(label);
            row.appendChild(select);
            container.appendChild(row);
        });
    }

    function appendEditableSubjectRow(subject = { subjectName: '', testScore: 0, examScore: 0 }) {
        const container = document.getElementById('edit-subjects');
        const row = document.createElement('div');
        row.className = 'edit-subject-row';

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.placeholder = 'Subject name';
        nameInput.value = subject.subjectName;
        nameInput.className = 'edit-subj-name';
        nameInput.style.flex = '1';
        nameInput.style.minWidth = '150px';

        const scoresWrap = document.createElement('div');
        scoresWrap.className = 'edit-subject-scores';

        const testLabel = document.createElement('label');
        testLabel.textContent = 'Test: ';
        const testInput = document.createElement('input');
        testInput.type = 'number';
        testInput.min = '0';
        testInput.max = '30';
        testInput.step = '0.5';
        testInput.value = subject.testScore;
        testInput.className = 'edit-subj-test';
        testLabel.appendChild(testInput);

        const examLabel = document.createElement('label');
        examLabel.textContent = 'Exam: ';
        const examInput = document.createElement('input');
        examInput.type = 'number';
        examInput.min = '0';
        examInput.max = '70';
        examInput.step = '0.5';
        examInput.value = subject.examScore;
        examInput.className = 'edit-subj-exam';
        examLabel.appendChild(examInput);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'btn-danger btn-sm';
        removeBtn.textContent = '✖';
        removeBtn.title = 'Remove subject';
        removeBtn.addEventListener('click', () => row.remove());

        scoresWrap.appendChild(testLabel);
        scoresWrap.appendChild(examLabel);
        scoresWrap.appendChild(removeBtn);

        row.appendChild(nameInput);
        row.appendChild(scoresWrap);
        container.appendChild(row);
    }

    function openEditStudentModal(index) {
        isAddingStudent = false;
        editIndex = index;
        const student = students[index];
        if (!student) return;

        document.getElementById('edit-modal-title').textContent = `Edit Student — ${student.name}`;
        document.getElementById('edit-name').value = student.name;
        document.getElementById('edit-gender').value = student.gender === 'FEMALE' ? 'FEMALE' : 'MALE';
        document.getElementById('edit-teacher-comment').value = student.teacherComment || '';
        document.getElementById('edit-head-comment').value = student.headComment || '';

        const subjContainer = document.getElementById('edit-subjects');
        subjContainer.innerHTML = '';
        student.subjects.forEach(subj => appendEditableSubjectRow(subj));

        renderDomainEditors('edit-affective', currentSchool.domains.affective, student.affective, 'affective');
        renderDomainEditors('edit-psychomotor', currentSchool.domains.psychomotor, student.psychomotor, 'psychomotor');

        openModal('edit-overlay');
    }

    function openAddStudentModal() {
        isAddingStudent = true;
        editIndex = -1;

        document.getElementById('edit-modal-title').textContent = 'Add New Student';
        document.getElementById('edit-name').value = '';
        document.getElementById('edit-gender').value = 'MALE';
        document.getElementById('edit-teacher-comment').value = '';
        document.getElementById('edit-head-comment').value = '';

        const subjContainer = document.getElementById('edit-subjects');
        subjContainer.innerHTML = '';
        const templateSubjects = students.length
            ? students[0].subjects.map(s => ({ subjectName: s.subjectName, testScore: 0, examScore: 0 }))
            : [{ subjectName: 'English Language', testScore: 0, examScore: 0 }, { subjectName: 'Mathematics', testScore: 0, examScore: 0 }];
        templateSubjects.forEach(subj => appendEditableSubjectRow(subj));

        renderDomainEditors('edit-affective', currentSchool.domains.affective, {}, 'affective');
        renderDomainEditors('edit-psychomotor', currentSchool.domains.psychomotor, {}, 'psychomotor');

        openModal('edit-overlay');
    }

    function saveEditedStudent() {
        const name = document.getElementById('edit-name').value.trim();
        const gender = document.getElementById('edit-gender').value;
        if (!name) {
            showToast('Student name cannot be empty.', 'error');
            return;
        }

        const rows = Array.from(document.querySelectorAll('#edit-subjects .edit-subject-row'));
        if (!rows.length) {
            showToast('Add at least one subject.', 'error');
            return;
        }

        const updatedSubjects = [];
        for (const row of rows) {
            const subjName = row.querySelector('.edit-subj-name').value.trim();
            const testScore = Number(row.querySelector('.edit-subj-test').value);
            const examScore = Number(row.querySelector('.edit-subj-exam').value);

            if (!subjName) {
                showToast('Every subject row must have a name.', 'error');
                return;
            }
            if (!Number.isFinite(testScore) || testScore < 0 || testScore > 30) {
                showToast(`${subjName}: Test score must be 0–30.`, 'error');
                return;
            }
            if (!Number.isFinite(examScore) || examScore < 0 || examScore > 70) {
                showToast(`${subjName}: Exam score must be 0–70.`, 'error');
                return;
            }
            updatedSubjects.push({
                subjectName: subjName,
                testScore,
                examScore,
                totalScore: round2(testScore + examScore)
            });
        }

        const affective = {};
        document.querySelectorAll('#edit-affective select').forEach(sel => {
            if (sel.value) affective[sel.dataset.domainName] = sel.value;
        });
        const psychomotor = {};
        document.querySelectorAll('#edit-psychomotor select').forEach(sel => {
            if (sel.value) psychomotor[sel.dataset.domainName] = sel.value;
        });

        const studentObj = {
            name,
            gender,
            subjects: updatedSubjects,
            totalScore: 0,
            average: 0,
            cumulative: 0,
            affective,
            psychomotor,
            teacherComment: document.getElementById('edit-teacher-comment').value.trim(),
            headComment: document.getElementById('edit-head-comment').value.trim()
        };
        recomputeStudentScores(studentObj);

        if (isAddingStudent) {
            students.push(studentObj);
            showStudentPanel();
            showToast(`Added ${name}.`, 'success');
        } else if (editIndex >= 0 && students[editIndex]) {
            students[editIndex] = studentObj;
            showToast(`Updated ${name}.`, 'success');
        }

        closeModal('edit-overlay');
        updateStudentList();
    }

    // ---------- Boost & Undo Boost ----------
    function boostAllScores() {
        if (!students.length) {
            showToast('No students loaded.', 'warning');
            return;
        }
        const raw = prompt('Enter marks to add (or negative to deduct) for every Test and Exam score.\nScores are clamped safely to 0–30 (Test) and 0–70 (Exam):', '5');
        if (raw === null) return;
        const boost = Number(raw);
        if (!Number.isFinite(boost) || boost === 0) {
            showToast('Enter a valid non-zero number.', 'warning');
            return;
        }

        lastBoostSnapshot = JSON.parse(JSON.stringify(students));
        document.getElementById('btn-undo-boost').disabled = false;

        students.forEach(student => {
            student.subjects.forEach(subject => {
                subject.testScore = round2(Math.max(0, Math.min(30, subject.testScore + boost)));
                subject.examScore = round2(Math.max(0, Math.min(70, subject.examScore + boost)));
                subject.totalScore = round2(subject.testScore + subject.examScore);
            });
            recomputeStudentScores(student);
        });

        updateStudentList();
        showToast(`Adjusted all scores by ${boost > 0 ? '+' : ''}${boost}. Click "Undo Boost" to revert.`, 'success');
    }

    function undoBoost() {
        if (!lastBoostSnapshot) return;
        students = lastBoostSnapshot;
        lastBoostSnapshot = null;
        document.getElementById('btn-undo-boost').disabled = true;
        updateStudentList();
        showToast('Reverted last score boost.', 'info');
    }

    // ---------- Pass / Weak Pass / Fail Summary & Excel Export ----------
    function categorizeStudents() {
        recomputeAllMetricsAndPositions();
        const { passThreshold, weakPassThreshold } = getActiveSettings();
        const sorted = [...students].sort((a, b) => (a.position || 9999) - (b.position || 9999));
        return {
            passed: sorted.filter(s => s.cumulative >= passThreshold),
            weakPassed: sorted.filter(s => s.cumulative >= weakPassThreshold && s.cumulative < passThreshold),
            failed: sorted.filter(s => s.cumulative < weakPassThreshold)
        };
    }

    function showPassFailList() {
        if (!students.length) {
            showToast('No students loaded.', 'warning');
            return;
        }
        const { passed, weakPassed, failed } = categorizeStudents();

        const renderSection = (title, color, arr) => {
            if (!arr.length) {
                return `<h3 style="color:${color}; margin-bottom:6px;">${escapeHtml(title)} (0)</h3><p class="empty-state">None</p>`;
            }
            const rows = arr.map((s, i) => `
                <tr>
                    <td style="text-align:center;">${i + 1}</td>
                    <td>${escapeHtml(s.name)}</td>
                    <td style="text-align:center;">${s.average.toFixed(2)}%</td>
                    <td style="text-align:center;">${s.cumulative.toFixed(2)}%</td>
                    <td style="text-align:center;">${getPositionSuffix(s.position)}</td>
                </tr>
            `).join('');
            return `
                <h3 style="color:${color}; margin-bottom:6px;">${escapeHtml(title)} (${arr.length})</h3>
                <table class="data-table">
                    <thead>
                        <tr><th>S/N</th><th>Student Name</th><th>Term Avg</th><th>Cumulative</th><th>Position</th></tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            `;
        };

        document.getElementById('passFailContent').innerHTML =
            renderSection('Pass', '#0d6efd', passed) +
            renderSection('Weak Pass', '#d97706', weakPassed) +
            renderSection('Fail', '#dc3545', failed);

        openModal('passfail-overlay');
    }

    function exportPassFailToExcel() {
        if (!students.length) return;
        const ctx = getFormContext();
        const { passed, weakPassed, failed } = categorizeStudents();

        const makeSheet = (arr, title, category) => {
            const rows = arr.map((s, i) => ({
                'S/N': i + 1,
                'Student Name': s.name,
                'Term Average (%)': s.average.toFixed(2),
                'Cumulative (%)': s.cumulative.toFixed(2),
                'Position': getPositionSuffix(s.position),
                'Category': category
            }));
            const ws = XLSX.utils.json_to_sheet(rows, { origin: 'A3' });
            XLSX.utils.sheet_add_aoa(ws, [[title]], { origin: 'A1' });
            XLSX.utils.sheet_add_aoa(ws, [[`${currentSchool.name} — ${ctx.class1} (${ctx.termSession}, ${ctx.session})`]], { origin: 'A2' });
            ws['!cols'] = [{ wch: 6 }, { wch: 28 }, { wch: 16 }, { wch: 16 }, { wch: 12 }, { wch: 14 }];
            ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 5 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: 5 } }];
            return ws;
        };

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, makeSheet(passed, 'LIST OF PASS STUDENTS', 'Pass'), 'Pass');
        XLSX.utils.book_append_sheet(wb, makeSheet(weakPassed, 'LIST OF WEAK PASS STUDENTS', 'Weak Pass'), 'Weak Pass');
        XLSX.utils.book_append_sheet(wb, makeSheet(failed, 'LIST OF FAIL STUDENTS', 'Fail'), 'Fail');

        const fileName = `${sanitizeFileName(currentSchool.shortName)}_${sanitizeFileName(ctx.class1)}_${sanitizeFileName(ctx.termSession)}_Pass_WeakPass_Fail.xlsx`;
        XLSX.writeFile(wb, fileName);
        showToast('Exported Pass/Weak Pass/Fail Excel workbook.', 'success');
    }

    // ---------- CSV Export (RFC-4180 escaped + positions guaranteed) ----------
    function csvEscape(val) {
        const str = val == null ? '' : String(val);
        if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
        return str;
    }

    function exportToCSV() {
        if (!students.length) {
            showToast('No student data to export.', 'warning');
            return;
        }
        recomputeAllMetricsAndPositions();
        const ctx = getFormContext();

        const allSubjects = [];
        const seenSubj = new Set();
        students.forEach(s => s.subjects.forEach(sub => {
            if (!seenSubj.has(sub.subjectName)) {
                seenSubj.add(sub.subjectName);
                allSubjects.push(sub.subjectName);
            }
        }));

        const headers = ['Student Name', 'Gender', 'Average Score', 'Cumulative Score', 'Overall Position', 'Total Score'];
        allSubjects.forEach(name => {
            headers.push(`${name} Test`, `${name} Exam`, `${name} Total`, `${name} Grade`, `${name} Position`);
        });

        const ranked = [...students].sort((a, b) => (a.position || 9999) - (b.position || 9999));
        const lines = [headers.map(csvEscape).join(',')];

        ranked.forEach(student => {
            const row = [
                student.name,
                student.gender,
                student.average.toFixed(2),
                student.cumulative.toFixed(2),
                getPositionSuffix(student.position),
                student.totalScore
            ];
            allSubjects.forEach(name => {
                const sub = student.subjects.find(s => s.subjectName === name);
                if (sub) {
                    const { grade } = calculateGradeAndRemark(sub.totalScore);
                    row.push(sub.testScore, sub.examScore, sub.totalScore, grade, getPositionSuffix(sub.position));
                } else {
                    row.push('', '', '', '', '');
                }
            });
            lines.push(row.map(csvEscape).join(','));
        });

        const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${sanitizeFileName(currentSchool.shortName)}_${sanitizeFileName(ctx.class1)}_${sanitizeFileName(ctx.termSession)}_Results.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        showToast('CSV exported successfully.', 'success');
    }

    // ---------- Interactive Analytics (with bundled Chart.js) ----------
    function showAnalytics() {
        if (!students.length) {
            showToast('No student data to analyze.', 'warning');
            return;
        }
        recomputeAllMetricsAndPositions();
        destroyCharts();

        const { passed, weakPassed, failed } = categorizeStudents();
        const total = students.length;
        const cums = students.map(s => s.cumulative);
        const classAvg = cums.reduce((a, b) => a + b, 0) / total;
        const highest = Math.max(...cums);
        const lowest = Math.min(...cums);
        const passRate = ((passed.length / total) * 100).toFixed(1);

        const subjectStats = [];
        const subjNames = [];
        students.forEach(s => s.subjects.forEach(sub => {
            if (!subjNames.includes(sub.subjectName)) subjNames.push(sub.subjectName);
        }));

        const gradeCounts = { A: 0, B: 0, C: 0, D: 0, E: 0 };
        subjNames.forEach(name => {
            const scores = [];
            students.forEach(s => {
                const sub = s.subjects.find(x => x.subjectName === name);
                if (sub) {
                    scores.push(sub.totalScore);
                    const { grade } = calculateGradeAndRemark(sub.totalScore);
                    gradeCounts[grade] = (gradeCounts[grade] || 0) + 1;
                }
            });
            if (scores.length) {
                subjectStats.push({
                    name,
                    avg: round2(scores.reduce((a, b) => a + b, 0) / scores.length),
                    high: Math.max(...scores),
                    low: Math.min(...scores)
                });
            }
        });

        const tableRows = subjectStats.map(s => `
            <tr>
                <td>${escapeHtml(s.name)}</td>
                <td style="text-align:center; font-weight:700;">${s.avg.toFixed(2)}%</td>
                <td style="text-align:center;">${s.high}</td>
                <td style="text-align:center;">${s.low}</td>
            </tr>
        `).join('');

        document.getElementById('popup-title').textContent = `Class Analytics — ${getFormContext().class1}`;
        document.getElementById('btn-popup-pdf').style.display = 'none';
        document.getElementById('btn-popup-edit').style.display = 'none';
        document.getElementById('popup-body').innerHTML = `
            <div class="stats-grid">
                <div class="stat-card"><h4>Total Students</h4><p class="stat-value">${total}</p></div>
                <div class="stat-card"><h4>Class Average</h4><p class="stat-value">${classAvg.toFixed(2)}%</p></div>
                <div class="stat-card"><h4>Pass Rate</h4><p class="stat-value" style="color:#198754;">${passRate}%</p></div>
                <div class="stat-card"><h4>Score Range</h4><p class="stat-value" style="font-size:1.1rem;">${lowest.toFixed(1)}% – ${highest.toFixed(1)}%</p></div>
            </div>
            <div class="charts-grid">
                <div class="chart-card">
                    <h4>Pass / Weak Pass / Fail</h4>
                    <canvas id="chart-status" height="220"></canvas>
                </div>
                <div class="chart-card">
                    <h4>Subject Grade Distribution (A–E)</h4>
                    <canvas id="chart-grades" height="220"></canvas>
                </div>
            </div>
            <div class="chart-card" style="margin-bottom:18px;">
                <h4>Average Score by Subject</h4>
                <canvas id="chart-subjects" height="120"></canvas>
            </div>
            <table class="data-table">
                <thead>
                    <tr><th>Subject</th><th style="text-align:center;">Average</th><th style="text-align:center;">Highest</th><th style="text-align:center;">Lowest</th></tr>
                </thead>
                <tbody>${tableRows}</tbody>
            </table>
        `;

        openModal('popup-overlay');

        if (typeof window.Chart !== 'undefined') {
            activeCharts.push(new window.Chart(document.getElementById('chart-status'), {
                type: 'doughnut',
                data: {
                    labels: ['Pass', 'Weak Pass', 'Fail'],
                    datasets: [{
                        data: [passed.length, weakPassed.length, failed.length],
                        backgroundColor: ['#0d6efd', '#f59e0b', '#dc3545']
                    }]
                },
                options: { responsive: true, plugins: { legend: { position: 'bottom' } } }
            }));

            activeCharts.push(new window.Chart(document.getElementById('chart-grades'), {
                type: 'bar',
                data: {
                    labels: ['A', 'B', 'C', 'D', 'E'],
                    datasets: [{
                        label: 'Count',
                        data: [gradeCounts.A, gradeCounts.B, gradeCounts.C, gradeCounts.D, gradeCounts.E],
                        backgroundColor: ['#198754', '#0d6efd', '#0dcaf0', '#f59e0b', '#dc3545']
                    }]
                },
                options: { responsive: true, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } }
            }));

            activeCharts.push(new window.Chart(document.getElementById('chart-subjects'), {
                type: 'bar',
                data: {
                    labels: subjectStats.map(s => s.name),
                    datasets: [{
                        label: 'Average (%)',
                        data: subjectStats.map(s => s.avg),
                        backgroundColor: currentSchool.theme.primary
                    }]
                },
                options: {
                    responsive: true,
                    plugins: { legend: { display: false } },
                    scales: { y: { beginAtZero: true, max: 100 } }
                }
            }));
        }
    }

    // ---------- Settings Modal ----------
    function openSettingsModal() {
        const s = getActiveSettings();
        document.getElementById('setting-pass').value = s.passThreshold;
        document.getElementById('setting-weak').value = s.weakPassThreshold;
        document.getElementById('setting-cumulative').value = s.cumulativeMode;
        document.getElementById('setting-pdf-quality').value = s.pdfQuality;
        document.getElementById('setting-pdf-quality-val').textContent = Number(s.pdfQuality).toFixed(2);
        openModal('settings-overlay');
    }

    function handleSaveSettings() {
        const passThreshold = Number(document.getElementById('setting-pass').value);
        const weakPassThreshold = Number(document.getElementById('setting-weak').value);
        const cumulativeMode = document.getElementById('setting-cumulative').value;
        const pdfQuality = Number(document.getElementById('setting-pdf-quality').value);

        if (!Number.isFinite(passThreshold) || passThreshold < 1 || passThreshold > 100) {
            showToast('Pass threshold must be between 1 and 100.', 'error');
            return;
        }
        if (!Number.isFinite(weakPassThreshold) || weakPassThreshold < 0 || weakPassThreshold >= passThreshold) {
            showToast('Weak pass threshold must be between 0 and below Pass threshold.', 'error');
            return;
        }

        if (saveActiveSettings({ passThreshold, weakPassThreshold, cumulativeMode, pdfQuality })) {
            updateThresholdLabels();
            if (students.length) updateStudentList();
            closeModal('settings-overlay');
            showToast(`Saved settings for ${currentSchool.shortName}.`, 'success');
        }
    }

    // ---------- Event Wiring ----------
    function initEvents() {
        document.getElementById('sessionYear').value = getDefaultSession();
        document.getElementById('excelFile').addEventListener('change', handleExcelUpload);
        document.getElementById('student-search').addEventListener('input', updateStudentList);

        ['class1', 'termSession', 'sessionYear'].forEach(id => {
            document.getElementById(id).addEventListener('change', () => {
                if (students.length) updateStudentList();
            });
        });

        // Header buttons
        document.getElementById('btn-settings').addEventListener('click', openSettingsModal);
        document.getElementById('btn-reload').addEventListener('click', () => {
            if (confirm('Reload the app? In-memory students and open dialogs will clear; saved history remains.')) {
                window.location.reload();
            }
        });

        // History buttons
        document.getElementById('btn-load-history').addEventListener('click', loadHistory);
        document.getElementById('btn-save-history').addEventListener('click', () => saveResultsToHistory());
        document.getElementById('btn-export-history').addEventListener('click', exportHistoryBackup);
        document.getElementById('btn-import-history').addEventListener('click', () => {
            document.getElementById('history-import-input').click();
        });
        document.getElementById('history-import-input').addEventListener('change', importHistoryBackup);
        document.getElementById('btn-import-legacy').addEventListener('click', importLegacyHistory);
        document.getElementById('btn-clear-history').addEventListener('click', clearSchoolHistory);

        // Student toolbar buttons
        document.getElementById('btn-download-all').addEventListener('click', generateAllResultsCombinedPDF);
        document.getElementById('btn-download-zip').addEventListener('click', generateAllResultsZip);
        document.getElementById('btn-add-student').addEventListener('click', openAddStudentModal);
        document.getElementById('btn-boost-scores').addEventListener('click', boostAllScores);
        document.getElementById('btn-undo-boost').addEventListener('click', undoBoost);
        document.getElementById('btn-pass-fail').addEventListener('click', showPassFailList);
        document.getElementById('btn-export-csv').addEventListener('click', exportToCSV);
        document.getElementById('btn-analytics').addEventListener('click', showAnalytics);

        // Modal actions
        document.getElementById('btn-popup-pdf').addEventListener('click', () => {
            if (previewStudentIndex >= 0) generateSingleStudentPDF(previewStudentIndex);
        });
        document.getElementById('btn-popup-edit').addEventListener('click', () => {
            const idx = previewStudentIndex;
            closeModal('popup-overlay');
            if (idx >= 0) openEditStudentModal(idx);
        });
        document.getElementById('btn-add-subject-row').addEventListener('click', () => appendEditableSubjectRow());
        document.getElementById('btn-save-student').addEventListener('click', saveEditedStudent);
        document.getElementById('btn-export-passfail-excel').addEventListener('click', exportPassFailToExcel);

        document.getElementById('btn-confirm-sheet').addEventListener('click', () => {
            if (!pendingWorkbook) return;
            const sheetName = document.getElementById('sheet-picker-select').value;
            const wb = pendingWorkbook;
            pendingWorkbook = null;
            closeModal('sheet-picker-overlay');
            processWorksheet(wb, sheetName);
        });

        // Settings modal
        document.getElementById('setting-pdf-quality').addEventListener('input', e => {
            document.getElementById('setting-pdf-quality-val').textContent = Number(e.target.value).toFixed(2);
        });
        document.getElementById('btn-save-settings').addEventListener('click', handleSaveSettings);
        document.getElementById('btn-reset-settings').addEventListener('click', () => {
            const d = currentSchool.defaults;
            document.getElementById('setting-pass').value = d.passThreshold;
            document.getElementById('setting-weak').value = d.weakPassThreshold;
            document.getElementById('setting-cumulative').value = d.cumulativeMode;
            document.getElementById('setting-pdf-quality').value = d.pdfQuality;
            document.getElementById('setting-pdf-quality-val').textContent = Number(d.pdfQuality).toFixed(2);
        });

        // Close buttons & backdrop click
        document.querySelectorAll('[data-close-modal]').forEach(btn => {
            btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
        });
        document.querySelectorAll('.modal-overlay').forEach(overlay => {
            overlay.addEventListener('click', e => {
                if (e.target === overlay) closeModal(overlay.id);
            });
        });

        // Keyboard shortcuts
        document.addEventListener('keydown', e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                if (students.length) saveResultsToHistory();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
                e.preventDefault();
                if (students.length) generateAllResultsCombinedPDF();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
                e.preventDefault();
                if (students.length) exportToCSV();
            } else if (e.key === 'Escape') {
                closeAllModals();
            }
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        initSchoolSwitcher();
        initEvents();
        updateLegacyImportVisibility();
    });
})();
