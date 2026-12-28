/** Workbench transport contracts. Coordinates retain source units and axes. */
const finiteVector = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const staleRevision = (error) => error.status === 409 && error.message === 'stale or invalid state revision';

/** Create a source-coordinate camera ray, without intersecting display triangles. */
export function pointerRay(pane, origin, direction, revision) {
  if (!['native', 'sphere'].includes(pane) || !finiteVector(origin) || !finiteVector(direction)
      || Math.hypot(...direction) === 0) throw new Error('Invalid workbench camera ray');
  return { pane, ray_origin: [...origin], ray_direction: [...direction], revision };
}

/** Accept only a canonical sample for the currently displayed backend state. */
export function acceptSample(sample, state) {
  const address = sample?.address;
  const beta = address?.native_barycentric;
  return Boolean(sample && address && sample.revision === state.revision
    && sample.state_binding_digest === state.state_binding_digest
    && address.source_binding_digest === state.source_binding_digest
    && Number.isInteger(address.native_face_index) && address.native_face_index >= 0
    && finiteVector(beta) && beta.every((v) => v >= -1e-9 && v <= 1 + 1e-9)
    && Math.abs(beta.reduce((a, b) => a + b, 0) - 1) < 1e-8
    && finiteVector(sample.physical_point) && finiteVector(sample.spherical_point));
}

/** Hover is an ephemeral preview; a clicked material address stays latched. */
export function updateInspection(previous, kind, sample) {
  if (kind === 'hover') return { ...previous, hover: sample };
  if (kind === 'select') return { ...previous, selected: sample };
  throw new Error('Unknown inspection action');
}

/** Merge a state response without duplicating immutable connectivity/map arrays. */
export function mergeSnapshot(previous, patch) {
  if (!patch || patch.revision === undefined || !patch.state_binding_digest) throw new Error('Unbound workbench response');
  if (previous && patch.source_binding_digest && patch.source_binding_digest !== previous.source_binding_digest) {
    throw new Error('The reference surface changed; reload the workbench');
  }
  return { ...previous, ...patch, fields: { ...previous?.fields, ...patch.fields } };
}

/** Same-origin client; private arrays are fetched at runtime, never bundled. */
export class WorkbenchSession {
  constructor({ fetcher = globalThis.fetch.bind(globalThis), onState = () => {}, onInspection = () => {}, onError = () => {}, onTrace = () => {},
    onPreview = () => {}, onPreviewAccepted = () => {} } = {}) {
    Object.assign(this, { fetcher, onState, onInspection, onError, onTrace, onPreview, onPreviewAccepted });
    this.traces = [];
    this.deformationTraces = [];
    this.state = null;
    this.inspection = { hover: null, selected: null };
    this.sequence = { hover: 0, select: 0 };
    this.hoverPending = null;
    this.hoverRunning = false;
    this.mutationPending = null;
    this.mutationRunning = null;
    this.selectionRunning = null;
    this.refreshRunning = null;
    this.localPreview = null;
    this.pickingSuspended = false;
  }

  async request(path, body) {
    const response = await this.fetcher(`/api/workbench/${path}`, body === undefined ? { cache: 'no-store' } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(typeof data.error === 'string' ? data.error : data.error?.message || data.message || 'Workbench request failed');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async load() {
    this.state = mergeSnapshot(null, await this.request('state'));
    this.onState(this.state, true);
    return this.state;
  }

  refresh() {
    if (this.refreshRunning) return this.refreshRunning;
    const previous = this.state;
    this.refreshRunning = this.request('state').then(async (snapshot) => {
      if (this.state !== previous) return; // An authoritative mutation replied during the read.
      const next = mergeSnapshot(previous, snapshot);
      this.state = next;
      const selected = this.inspection.selected;
      this.inspection = { hover: null, selected };
      this.onState(next, false);
      this.onInspection(this.inspection);
      if (!selected) return;
      try {
        const sample = await this.request('pick', { address: selected.address, revision: next.revision });
        if (this.state === next && this.inspection.selected === selected && acceptSample(sample, next)) {
          this.inspection = updateInspection(this.inspection, 'select', sample);
          this.onInspection(this.inspection);
        }
      } catch (error) {
        if (!staleRevision(error)) this.onError(error);
      }
    }).finally(() => { this.refreshRunning = null; });
    return this.refreshRunning;
  }

  clearHover() {
    this.sequence.hover += 1;
    this.hoverPending = null;
    this.inspection = updateInspection(this.inspection, 'hover', null);
    this.onInspection(this.inspection);
  }

  tracePick(trace) {
    this.traces.push(trace);
    if (this.traces.length > 20) this.traces.shift();
    this.emitTrace();
  }

  traceDeformation(trace) {
    this.deformationTraces.push({ time_utc: new Date().toISOString(), ...trace });
    if (this.deformationTraces.length > 20) this.deformationTraces.shift();
    this.emitTrace();
  }

  emitTrace() {
    this.onTrace({ schema: 'workbench-pointer-receipt-v1', matrix_layout: 'Three.js column-major',
      chart_id: this.state?.sphere_chart?.id,
      queries: [...this.traces], deformation_events: [...this.deformationTraces] });
  }

  suspendPicking(suspend) {
    if (this.pickingSuspended === suspend) return;
    this.pickingSuspended = suspend;
    if (suspend) {
      this.sequence.select += 1;
      this.clearHover();
    }
  }

  /** Preview state is separate from the authoritative revision and addresses. */
  previewPose(frame, command) {
    this.localPreview = { frame, command: { ...command }, committing: null };
    this.suspendPicking(true);
    this.onPreview(frame, command);
  }

  cancelPreview({ keepPickingSuspended = false } = {}) {
    if (this.localPreview?.committing) return;
    const shown = Boolean(this.localPreview);
    this.localPreview = null;
    this.suspendPicking(keepPickingSuspended);
    if (shown) this.onState(this.state, false);
  }

  commitPreview() {
    const pose = this.localPreview;
    if (!pose) { this.suspendPicking(false); return Promise.resolve(null); }
    if (!pose.committing) pose.committing = this.finishPreview(pose);
    return pose.committing;
  }

  async finishPreview(pose) {
    let accepted = false;
    try {
      await this.deform(pose.command);
      if (this.localPreview !== pose) return null;
      accepted = true;
      return this.onPreviewAccepted(pose.frame, this.state, pose.command);
    } catch (problem) {
      if (this.localPreview === pose) throw problem;
      return null;
    } finally {
      if (this.localPreview === pose) {
        this.localPreview = null;
        this.suspendPicking(false);
        this.onState(this.state, false);
        const selected = this.inspection.selected;
        if (accepted && selected) {
          try { await this.pick({ address: selected.address }, 'select'); }
          catch (problem) { this.onError(problem); }
        }
      }
    }
  }

  pick(payload, kind = 'select', sequence = ++this.sequence[kind], context = null) {
    if (this.pickingSuspended) return Promise.resolve(null);
    const pending = this.resolvePick(payload, kind, sequence, context);
    if (kind === 'select') {
      this.selectionRunning = pending;
      const clear = () => { if (this.selectionRunning === pending) this.selectionRunning = null; };
      void pending.then(clear, clear);
    }
    return pending;
  }

  /** Focus may use a point only after current geometry and selection settle. */
  async waitForInspection() {
    while (this.mutationRunning || this.selectionRunning) {
      await Promise.all([this.mutationRunning, this.selectionRunning].filter(Boolean));
    }
    if (this.pickingSuspended) return null;
    const sample = this.inspection.selected || this.inspection.hover;
    return acceptSample(sample, this.state) ? sample : null;
  }

  async resolvePick(payload, kind, sequence, context, mayRefresh = true) {
    const displayed = this.state;
    const revision = displayed.revision;
    const hoverSequenceAtRequest = this.sequence.hover;
    const request = { ...payload, revision };
    const trace = { time_utc: new Date().toISOString(), interaction: kind, sequence, request, display: context };
    let result;
    try { result = await this.request('pick', request); }
    catch (error) {
      if (staleRevision(error) && mayRefresh) {
        this.tracePick({ ...trace, disposition: 'stale-revision', error: { status: error.status, message: error.message } });
        if (this.state === displayed) await this.refresh();
        if (sequence !== this.sequence[kind] || this.pickingSuspended) return null;
        // The binding covers the displacement endpoint, while Amount determines the displayed wall.
        const sameWall = displayed.state_binding_digest === this.state.state_binding_digest
          && displayed.amount === this.state.amount;
        if (this.state.revision !== revision && (sameWall || payload.address || payload.target === 'handle')) {
          return this.resolvePick(payload, kind, sequence, context, false);
        }
        error.wallRefreshed = this.state.revision !== revision;
        throw error;
      }
      const expectedMiss = error.status === 404 && ['native', 'sphere'].includes(payload.pane)
        && Array.isArray(payload.ray_origin) && Array.isArray(payload.ray_direction);
      if (expectedMiss) {
        const current = sequence === this.sequence[kind] && revision === this.state.revision;
        this.tracePick({ ...trace, disposition: current ? 'miss' : 'stale-discarded',
          error: { status: error.status, message: error.message }, revision_at_reply: this.state.revision });
        if (current && (kind === 'hover' || hoverSequenceAtRequest === this.sequence.hover)) this.clearHover();
        return null;
      }
      this.tracePick({ ...trace, disposition: 'request-error', error: { status: error.status, message: error.message } });
      throw error;
    }
    const record = (disposition) => this.tracePick({ ...trace, reply: result, disposition, revision_at_reply: this.state.revision });
    if (sequence !== this.sequence[kind] || revision !== this.state.revision) { record('stale-discarded'); return null; }
    if (!result.address || result.hit === false) {
      record('miss');
      if (kind === 'hover') this.clearHover();
      return null;
    }
    if (!acceptSample(result, this.state)) { record('binding-rejected'); return null; }
    record('accepted');
    this.inspection = updateInspection(this.inspection, kind, result);
    this.onInspection(this.inspection);
    return result;
  }

  hover(payload, context = null) {
    if (this.pickingSuspended) return;
    this.hoverPending = { payload, context, sequence: ++this.sequence.hover };
    if (!this.hoverRunning) void this.flushHover();
  }

  async flushHover() {
    this.hoverRunning = true;
    try {
      while (this.hoverPending) {
        const { payload, context, sequence } = this.hoverPending;
        this.hoverPending = null;
        try { await this.pick(payload, 'hover', sequence, context); }
        catch (error) { if (error.status !== 409) this.onError(error); }
      }
    } finally { this.hoverRunning = false; }
  }

  deform(command) {
    this.mutationPending = command;
    if (!this.mutationRunning) this.mutationRunning = this.flushMutation().finally(() => { this.mutationRunning = null; });
    return this.mutationRunning;
  }

  async flushMutation() {
    do {
      while (this.mutationPending) {
        const command = this.mutationPending;
        this.mutationPending = null;
        let patch;
        try {
          patch = await this.request('deform', { ...command, revision: this.state.revision });
        } catch (error) {
          if (staleRevision(error)) {
            await this.refresh();
            this.mutationPending = null; // Commands were authored for the old handle or pose.
            error.wallRefreshed = true;
          }
          throw error;
        }
        if (patch.revision < this.state.revision) {
          this.mutationPending = null;
          const error = new Error('A newer edit is already displayed');
          error.wallRefreshed = true;
          throw error;
        }
        this.clearHover();
        this.sequence.select += 1;
        this.state = mergeSnapshot(this.state, patch);
        this.onState(this.state, false);
      }
      const selected = this.inspection.selected;
      if (selected) {
        try { await this.pick({ address: selected.address }, 'select'); }
        catch (error) { this.onError(error); }
      }
    } while (this.mutationPending);
  }
}
