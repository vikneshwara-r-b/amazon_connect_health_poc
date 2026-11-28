// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0
/**
 * "View FHIR record in AWS HealthLake" modal.
 *
 * Queries HealthLake live (via GET /api/fhir/patient/<id>/explore) for the patient
 * currently open in the portal and shows HealthLake's response unmodified, plus the
 * request URL, status, duration and request id. Read-only.
 *
 * Everything is rendered with textContent / DOM APIs -- the FHIR payload is shown
 * as text, never parsed as HTML.
 */
(function () {
    'use strict';

    // Must match FHIR_EXPLORER_SEARCH (+ Patient) in backend/server.py.
    const RESOURCE_TYPES = [
        'Patient',
        'Condition',
        'MedicationRequest',
        'MedicationStatement',
        'Observation',
        'Encounter',
        'DocumentReference'
    ];

    let modal = null;
    const els = {};
    let requestSeq = 0;          // ignore responses from superseded requests
    let previouslyFocused = null;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function addRow(container, label, key) {
        container.appendChild(el('div', 'fhir-meta-label', label));
        const value = el('div', 'fhir-meta-value');
        value.dataset.key = key;
        container.appendChild(value);
        els[key] = value;
    }

    function build() {
        modal = el('div', 'fhir-modal-backdrop');
        modal.id = 'fhirRecordModal';
        modal.addEventListener('mousedown', (e) => { if (e.target === modal) close(); });

        const dialog = el('div', 'fhir-modal');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'fhirModalTitle');

        // Header
        const header = el('div', 'fhir-modal-header');
        const title = el('h2', 'fhir-modal-title', 'FHIR record in AWS HealthLake');
        title.id = 'fhirModalTitle';
        const closeBtn = el('button', 'fhir-modal-close');
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', 'Close');
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', close);
        header.append(title, closeBtn);

        // Body
        const body = el('div', 'fhir-modal-body');
        body.appendChild(el('p', 'fhir-modal-intro',
            "The API sends each request to HealthLake's FHIR R4 REST endpoint, signed with AWS SigV4. " +
            "Below is HealthLake's response, unmodified. Read-only."));

        els.patient = el('div', 'fhir-patient-context');
        body.appendChild(els.patient);

        const label = el('label', 'fhir-field-label', 'Resource type');
        label.htmlFor = 'fhirResourceType';
        body.appendChild(label);

        const controls = el('div', 'fhir-controls');
        els.select = el('select', 'fhir-select');
        els.select.id = 'fhirResourceType';
        RESOURCE_TYPES.forEach((type) => {
            const opt = el('option', null, type);
            opt.value = type;
            els.select.appendChild(opt);
        });
        els.select.addEventListener('change', send);
        els.sendBtn = el('button', 'fhir-send-btn', 'Send request');
        els.sendBtn.type = 'button';
        els.sendBtn.addEventListener('click', send);
        controls.append(els.select, els.sendBtn);
        body.appendChild(controls);

        els.error = el('div', 'fhir-error');
        els.error.hidden = true;
        body.appendChild(els.error);

        els.meta = el('div', 'fhir-meta');
        addRow(els.meta, 'Request', 'request');
        addRow(els.meta, 'Status', 'status');
        addRow(els.meta, 'Duration', 'duration');
        addRow(els.meta, 'Request id', 'requestId');
        addRow(els.meta, 'Summary', 'summary');
        els.request.classList.add('fhir-mono');
        els.requestId.classList.add('fhir-mono');
        body.appendChild(els.meta);

        els.json = el('pre', 'fhir-json');
        els.json.tabIndex = 0;
        body.appendChild(els.json);

        dialog.append(header, body);
        modal.appendChild(dialog);
        document.body.appendChild(modal);

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && modal && modal.classList.contains('open')) close();
        });
    }

    function patientId() {
        return window.currentPatientId || null;
    }

    function open() {
        const id = patientId();
        if (!id) {
            if (typeof showMinimalNotification === 'function') showMinimalNotification('Open a patient first');
            return;
        }
        if (!modal) build();

        const nameEl = document.getElementById('headerPatientName');
        const name = nameEl ? nameEl.textContent.trim() : '';
        els.patient.replaceChildren();
        if (name) els.patient.appendChild(el('strong', null, name));
        const idLabel = el('span', 'fhir-patient-id');
        idLabel.append('Patient ID ', el('code', 'fhir-mono', id));
        els.patient.appendChild(idLabel);

        els.select.value = 'Patient';
        previouslyFocused = document.activeElement;
        modal.classList.add('open');
        document.body.classList.add('fhir-modal-open');
        els.select.focus();
        send();
    }

    function close() {
        if (!modal) return;
        requestSeq++; // drop any in-flight response
        modal.classList.remove('open');
        document.body.classList.remove('fhir-modal-open');
        if (previouslyFocused && typeof previouslyFocused.focus === 'function') previouslyFocused.focus();
    }

    function setLoading(loading) {
        els.sendBtn.disabled = loading;
        els.sendBtn.textContent = loading ? 'Sending…' : 'Send request';
        els.meta.classList.toggle('loading', loading);
        els.json.classList.toggle('loading', loading);
    }

    function showError(message) {
        els.error.textContent = message;
        els.error.hidden = false;
        els.meta.hidden = true;
        els.json.hidden = true;
    }

    function summarize(type, status, body) {
        if (status < 200 || status >= 300) {
            if (body && body.resourceType === 'OperationOutcome' && Array.isArray(body.issue) && body.issue.length) {
                const issue = body.issue[0];
                return 'OperationOutcome · ' + (issue.diagnostics || issue.details?.text || issue.code || 'error');
            }
            return 'HealthLake returned an error';
        }
        if (!body || typeof body !== 'object') return 'Non-JSON response';

        if (body.resourceType === 'Bundle') {
            const returned = Array.isArray(body.entry) ? body.entry.length : 0;
            const total = typeof body.total === 'number' ? body.total : null;
            if (returned === 0) return 'Bundle (' + (body.type || 'searchset') + ') · no ' + type + ' resources for this patient';
            let text = 'Bundle (' + (body.type || 'searchset') + ') · ' + returned + ' ' + type +
                (returned === 1 ? ' resource' : ' resources') + ' returned';
            if (total !== null && total > returned) text += ' of ' + total;
            const hasNext = Array.isArray(body.link) && body.link.some((l) => l.relation === 'next');
            if (hasNext) text += ' · more pages available (first 100 shown)';
            return text;
        }

        const meta = body.meta || {};
        const parts = [body.resourceType || type];
        if (meta.versionId) parts.push('version ' + meta.versionId);
        if (meta.lastUpdated) parts.push('last updated ' + meta.lastUpdated + ' (set by HealthLake)');
        return parts.join(' · ');
    }

    async function send() {
        const id = patientId();
        if (!id) return;
        const type = els.select.value;
        const seq = ++requestSeq;
        const backendUrl = window.BACKEND_URL || 'http://localhost:5000';

        els.error.hidden = true;
        setLoading(true);

        let data;
        try {
            const resp = await fetch(
                backendUrl + '/api/fhir/patient/' + encodeURIComponent(id) +
                '/explore?type=' + encodeURIComponent(type)
            );
            if (seq !== requestSeq) return;
            if (resp.status === 401) {
                showError('Your session has expired. Sign in again to query HealthLake.');
                return;
            }
            data = await resp.json();
        } catch (e) {
            if (seq !== requestSeq) return;
            showError('Could not reach the API: ' + (e.message || e));
            return;
        } finally {
            if (seq === requestSeq) setLoading(false);
        }
        if (seq !== requestSeq) return;

        if (!data || !data.success) {
            showError((data && data.error) || 'The request failed.');
            return;
        }

        // The API passes HealthLake's body through as raw text so key order is
        // preserved exactly; parse it here only for the summary and indentation.
        let parsed = null;
        if (typeof data.body === 'string') {
            try { parsed = JSON.parse(data.body); } catch (e) { parsed = null; }
        }

        els.meta.hidden = false;
        els.json.hidden = false;
        els.request.textContent = data.request.method + ' ' + data.request.url;
        els.status.textContent = 'HTTP ' + data.status + (data.statusText ? ' (' + data.statusText + ')' : '');
        els.status.classList.toggle('fhir-status-error', data.status < 200 || data.status >= 300);
        els.duration.textContent = data.durationMs + ' ms (AWS SigV4, service healthlake)';
        els.requestId.textContent = data.requestId || '—';
        els.summary.textContent = summarize(type, data.status, parsed);
        els.json.textContent = parsed !== null
            ? JSON.stringify(parsed, null, 2)
            : (data.body || '(empty response body)');
        els.json.scrollTop = 0;
    }

    window.openFhirRecordModal = open;
    window.closeFhirRecordModal = close;
})();
