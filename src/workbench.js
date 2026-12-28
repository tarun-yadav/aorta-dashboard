import './workbench.css';
import { SurfacePane } from './lib/workbench/pane.js';
import { WorkbenchSession, acceptSample } from './lib/workbench/protocol.js';
import { setDisplacement, originalGeometryCommand, isPartialRotation } from './lib/workbench/commands.js';
import { PosePreview, previewAgreement } from './lib/workbench/preview.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const pressureView = params.get('view') === 'pressure';
const pressureLinks = [...document.querySelectorAll('[data-pressure]')];
const pressureSuffix = { reference: '/reference', low: '/low', mid: '/mid', loaded: '' };
let pressureLevel = Object.hasOwn(pressureSuffix, params.get('at')) ? params.get('at') : 'loaded';
let api = pressureView ? `/api/workbench/pressure${pressureSuffix[pressureLevel]}` : '/api/workbench';
const panes = [];
let field = 'shape', mode = 'inspect', busy = false;
let previewModel = null, queuedPreview = null, previewAnimation = 0, previewSequence = 0;
let dragLimited = false, previewError = null;
let pickingHandle = false;
const number = (value, digits = 4) => Number.isFinite(value) ? Number(value.toPrecision(digits)).toString() : '—';

function status(text) { $('status').textContent = text; }
function error(error) {
  const message = error.wallRefreshed ? 'Wall updated. Try again.' : (error.message || 'Request failed');
  status(message);
  if (session.state?.provider_options) $('edit-hint').textContent = error.wallRefreshed && pickingHandle
    ? 'Wall updated. Click the handle location again.' : message;
  if (session.state) return;
  $('message-title').textContent = 'Workbench unavailable';
  $('message-body').textContent = error.message || 'Start the local workbench backend and reconnect.';
  $('message').hidden = false;
}

function row(list, name, value) {
  const term = document.createElement('dt'), detail = document.createElement('dd');
  term.textContent = name; detail.textContent = value; list.append(term, detail);
}

function inspector(inspection) {
  const selected = inspection.selected;
  const list = $('sample-values'); list.replaceChildren();
  $('selected-summary').textContent = selected ? 'Material point retained' : 'No point selected';
  if (selected && session.localPreview) {
    row(list, 'Status', 'The point follows the preview; measurements refresh after validation.');
  } else if (selected && acceptSample(selected, session.state)) {
    row(list, 'Movement', `${number(selected.movement)} source units`);
    if (Number.isFinite(selected.area_change_percent)) {
      row(list, pressureView ? 'Area change for this pressure step' : 'Containing face area change',
        `${number(selected.area_change_percent)}%`);
    }
    row(list, 'Location', 'Same native material address in both views');
  } else if (selected) row(list, 'Status', 'Updating this material point…');
  $('clear-selection').disabled = !selected;
  const technical = $('technical-values'); technical.replaceChildren();
  if (selected) {
    row(technical, 'Native face', String(selected.address.native_face_index));
    row(technical, 'Barycentric address', selected.address.native_barycentric.map((v) => number(v, 7)).join(', '));
  }
  if (session.state) {
    row(technical, 'Mesh', `${session.state.vertices_reference.length.toLocaleString()} vertices · ${session.state.faces.length.toLocaleString()} faces`);
    if (session.state.source_case) row(technical, 'Study scan', session.state.source_case.filename);
    if (pressureView) {
      const p = session.state.provider;
      row(technical, 'Load', `Uniform outward pressure, Δ(p/E) = ${number(p.pressure_over_E)}`);
      row(technical, 'Shell assumptions', `Stress-free reference. Uniform thickness h/L = ${p.thickness_over_L}. Isotropic neo-Hookean material, ν = ${p.poisson_ratio}.`);
      row(technical, 'Constraint', 'The existing cut is held fixed.');
    }
    if (session.state.capabilities.select_handle) row(technical, 'Handle vertex', String(session.state.preview_control.handle_vertex_index));
    row(technical, 'Revision', String(session.state.revision));
    row(technical, 'Length units', session.state.units?.length || 'source_length');
    row(technical, 'Source binding', session.state.source_binding_digest);
  }
}

function legends(state) {
  for (const kind of ['native', 'sphere']) {
    const element = $(`legend-${kind}`); element.replaceChildren();
    const title = document.createElement('span'); title.className = 'legend-title';
    title.textContent = field === 'shape' ? (kind === 'native' ? 'Pale outer face · slate reverse' : 'Shape · lighting only')
      : field === 'movement' ? 'Movement' : 'Compress ↔ expand';
    element.append(title);
    if (field === 'shape') continue;
    const range = state.field_ranges[field === 'movement' ? 'movement' : 'area_change_percent'];
    const gradient = document.createElement('span'); gradient.className = 'legend-ramp';
    gradient.style.background = field === 'movement' ? 'linear-gradient(90deg,#3d287e,#286ba0,#28a194,#9bd05b,#f5df54)' : 'linear-gradient(90deg,#477bd1,#e4e7eb,#d66a5c)';
    const label = document.createElement('span'); label.className = 'legend-range';
    const clipped = field !== 'movement' && state.provider.area_scale_clipped;
    label.textContent = `${clipped ? '≤ ' : ''}${number(range[0], 3)} → ${clipped ? '≥ ' : ''}${number(range[1], 3)} ${field === 'movement' ? 'source units' : '%'}`;
    element.append(gradient, label);
  }
}

function showPressure(state) {
  const levels = state.pressure_levels ?? [{ id: 'reference', pressure_over_E: 0 }, { id: 'loaded', pressure_over_E: .0001 }];
  for (const link of pressureLinks) {
    const level = levels.find(({ id }) => id === link.dataset.pressure);
    link.hidden = !level;
    if (level && level.id !== 'reference') link.textContent = number(level.pressure_over_E);
    if (link.dataset.pressure === pressureLevel) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const { total_area_change_percent: area, maximum_movement: movement } = state.provider;
  const reference = pressureLevel === 'reference';
  $('pressure-result').textContent = reference ? 'Reference · zero load'
    : `Loaded · wall area ${area >= 0 ? '+' : ''}${number(area)}%`;
  $('pressure-caption').textContent = reference ? 'FSGe shell · Original wall geometry'
    : `Uniform outward pressure · Cut fixed · Largest movement ${number(movement)} source units`;
  const local = state.pressure_summary;
  $('pressure-peak').hidden = !local || local.peak_face === null;
  $('pressure-contraction').hidden = !local || local.contraction_face === null;
  $('pressure-local').textContent = local && !reference
    ? `Peak +${number(local.maximum_expansion_percent)}% · ${local.contraction_faces} contracting faces` : '';
}

async function switchPressure(event) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const { dataset, href } = event.currentTarget;
  const next = dataset.pressure;
  if (busy || !session.state || session.refreshRunning || next === pressureLevel) return;
  const previous = pressureLevel;
  pressureLevel = next;
  api = `/api/workbench/pressure${pressureSuffix[next]}`;
  busy = true;
  session.suspendPicking(true);
  updateActionAvailability();
  status('Loading pressure level…');
  try {
    await session.refresh();
    history.replaceState(null, '', href);
  } catch (problem) {
    pressureLevel = previous;
    api = `/api/workbench/pressure${pressureSuffix[previous]}`;
    error(problem);
  } finally {
    busy = false;
    session.suspendPicking(false);
    updateActionAvailability();
  }
}

async function inspectPressureFace(face) {
  if (!Number.isInteger(face)) return;
  const address = { native_face_index: face, native_barycentric: [1/3, 1/3, 1/3],
    source_binding_digest: session.state.source_binding_digest };
  const sample = await requestSelection({ address });
  if (acceptSample(sample, session.state)) {
    toggleInspector(true);
    panes[1]?.focus(sample);
  }
}

function setField(next) {
  field = next;
  $('field').value = field;
  panes.forEach((pane) => pane.setField(field));
  if (session.state) {
    legends(session.state);
    inspector(session.inspection);
  }
}

function setMode(next, focusHandle = false) {
  if (busy || session.pickingSuspended) return;
  mode = next;
  document.querySelectorAll('[data-mode]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.mode === next)));
  panes.forEach((pane) => pane.setMode(pickingHandle ? 'inspect' : next));
  $('deform-controls').hidden = next !== 'deform';
  $('rotation-controls').hidden = next !== 'deform' || !session.state?.capabilities?.rotate_handle;
  $('inspector-title').textContent = next === 'deform' ? 'Deformation' : 'Inspection';
  if (next === 'deform' && !session.state?.provider_options) toggleInspector(true);
  if (next === 'deform' && focusHandle && session.state?.provider_options) panes[0]?.focus(session.state.handle, true);
  updateActionAvailability();
  editHint();
}

function toggleInspector(open = $('inspector').hidden) {
  $('inspector').hidden = !open;
  $('inspector-toggle').setAttribute('aria-expanded', String(open));
}

function updateActionAvailability() {
  const pending = busy || session.pickingSuspended || Boolean(session.mutationRunning || session.selectionRunning);
  if (pressureView) {
    $('pressure-peak').disabled = $('pressure-contraction').disabled = pending || !session.state;
    pressureLinks.forEach((link) => link.setAttribute('aria-disabled', String(busy || !session.state)));
  }
  const partialTurn = isPartialRotation(session.state);
  $('focus-selection').disabled = !session.state || pending;
  $('view-cut').disabled = !session.state?.boundary_loop?.length || pending;
  $('select-handle').disabled = !session.state || pending;
  $('apply-translation').disabled = !session.state?.capabilities?.translate_handle || pending || partialTurn;
  $('amount').disabled = !session.state || busy || Boolean(panes[0]?.dragging);
  $('reset-deformation').disabled = !session.state || pending;
  for (const id of ['edit-provider', 'choose-handle', 'focused-pull', 'show-before', 'show-after', 'saved-pull']) {
    $(id).disabled = !session.state?.provider_options || pending;
  }
  $('focused-pull').hidden = !session.state?.capabilities?.focused_pull;
  const canRotate = Boolean(session.state?.capabilities?.rotate_handle);
  $('rotate-handle').hidden = mode !== 'deform' || !canRotate;
  $('rotate-handle').disabled = !canRotate || pending;
  $('apply-rotation').disabled = !canRotate || pending || partialTurn;
  $('rotation-form').querySelectorAll('input').forEach((input) => { input.disabled = !canRotate || pending || partialTurn; });
  $('rotation-note').textContent = partialTurn ? 'Choose Original or Edited to change the rotation.'
    : 'Enter angles in degrees. The handle is the pivot. Amount blends between Original and Edited.';
  document.querySelectorAll('[data-mode]').forEach((button) => { button.disabled = busy || session.pickingSuspended; });
  $('translation-form').querySelectorAll('input').forEach((input) => { input.disabled = !session.state?.capabilities?.translate_handle || pending || partialTurn; });
  document.querySelectorAll('[data-axis]').forEach((button) => { button.disabled = !session.state?.capabilities?.translate_handle || pending; });
}

function editHint() {
  $('edit-hint').textContent = pickingHandle ? 'Click either surface. A new handle starts from the original wall.'
    : mode === 'deform' ? (isPartialRotation(session.state) ? 'Choose Original or Edited before editing this turn.'
      : 'Drag the center grip or a colored axis. The pale arrow shows the pull.')
      : 'Deform to drag. Pick handle to move the edit point.';
}

function armHandle(armed) {
  pickingHandle = armed;
  $('workbench').dataset.pickingHandle = String(armed);
  $('choose-handle').setAttribute('aria-pressed', String(armed));
  $('choose-handle').textContent = armed ? 'Cancel pick' : 'Pick handle';
  panes[0]?.setMode(armed ? 'inspect' : mode);
  editHint();
}

function showPull(state, frame = null) {
  if (!state.provider_options) return;
  const handle = state.preview_control.handle_vertex_index;
  const v = frame ? frame.vertices_current[handle].map((value, i) => value - state.vertices_reference[handle][i])
    : state.handle.translation;
  const amount = frame?.amount ?? state.amount;
  $('pull-readout').value = `${v.map((value, i) => `Δ${'XYZ'[i]} ${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(3)}`).join(' · ')} source units`;
  const travel = Math.hypot(...v), maximum = state.preview_control.maximum_translation_norm;
  const atLimit = travel >= maximum * (1 - 1e-8);
  $('travel-readout').value = `Travel ${travel.toFixed(3)} / ${maximum.toFixed(3)}${atLimit ? ' · at limit' : ''}`;
  $('travel-readout').dataset.atLimit = String(atLimit);
  $('travel-readout').title = atLimit ? 'Drag back toward the original point to reduce travel.' : 'Distance from the original handle position in source units.';
  $('show-before').setAttribute('aria-pressed', String(amount === 0));
  $('show-after').setAttribute('aria-pressed', String(amount === 1));
  $('focused-pull').setAttribute('aria-pressed', String(Boolean(state.provider.geodesic_power)));
}

function requestSelection(payload, context = null) {
  if (session.pickingSuspended) return Promise.resolve(null);
  const pending = session.pick(payload, 'select', undefined, context);
  if (payload.target === 'handle') status('Locating edit handle…');
  updateActionAvailability();
  return pending.then(async (result) => {
    if (result && context && pickingHandle) {
      if (await deform({ handle_address: result.address })) {
        armHandle(false);
        session.inspection.selected = null;
        session.onInspection(session.inspection);
        setMode('deform', true);
        status('Handle selected · drag the grip or an axis');
      }
      return result;
    }
    if (!result && context && pickingHandle) $('edit-hint').textContent = 'Click a visible point on the wall or its spherical map.';
    if (acceptSample(result, session.state)) {
      panes[0]?.focus(result);
      if (payload.target === 'handle') status('Edit handle located');
    }
    return result;
  }).catch(error).finally(updateActionAvailability);
}

async function deform(command, checkCurrentDisplacement = false) {
  if (previewModel && (busy || session.pickingSuspended)) return false;
  if (previewModel) panes[0].setMode('inspect');
  busy = true; document.body.dataset.busy = 'true'; status('Updating geometry…');
  updateActionAvailability();
  let failed = false;
  let completion = 'Local backend · ready';
  try {
    if (checkCurrentDisplacement) completion = (await setDisplacement(session, command.handle_translation)).message;
    else await session.deform(command);
  }
  catch (problem) { failed = true; error(problem); }
  finally {
    busy = false; document.body.dataset.busy = 'false';
    if (previewModel) panes[0].setMode(pickingHandle ? 'inspect' : mode);
    if (session.state?.provider_options) $('edit-provider').value = session.state.provider.name;
    updateActionAvailability(); if (!failed) status(completion);
  }
  return !failed;
}

function applyQueuedPreview() {
  previewAnimation = 0;
  const command = queuedPreview; queuedPreview = null;
  if (!command) return;
  try {
    const frame = command.handle_translation ? previewModel.translation(command.handle_translation,
      session.state.amount ? session.state.handle.endpoint_rotation_degrees : undefined)
      : previewModel.amount(session.state.displacement_vectors, command.amount);
    previewError = null;
    session.previewPose(frame, command);
  } catch (problem) {
    previewError = problem;
    session.cancelPreview({ keepPickingSuspended: true });
    status(problem.message);
  }
}

function queuePreview(command) {
  if (busy || !previewModel || (command.amount !== undefined && panes[0].dragging)) return;
  if (command.amount !== undefined) panes[0].setMode('inspect');
  queuedPreview = command;
  session.suspendPicking(true);
  updateActionAvailability();
  if (!previewAnimation) previewAnimation = requestAnimationFrame(applyQueuedPreview);
}

function cancelPreviewInput() {
  if (!previewModel || busy) return;
  if (previewAnimation) cancelAnimationFrame(previewAnimation);
  previewAnimation = 0; queuedPreview = null; previewError = null; dragLimited = false;
  session.cancelPreview();
  panes[0].restoreHandleControl(); panes[0].setMode(mode);
  $('amount').value = String(100 * session.state.amount);
  $('amount-value').value = `${Math.round(100 * session.state.amount)}%`;
  updateActionAvailability(); status('Preview canceled · last accepted pose restored');
}

async function validatePreview() {
  if (busy) return;
  if (previewAnimation) { cancelAnimationFrame(previewAnimation); applyQueuedPreview(); }
  if (previewError || !session.localPreview) {
    session.cancelPreview(); panes[0]?.restoreHandleControl(); panes[0]?.setMode(mode); updateActionAvailability();
    if (!previewError) status(dragLimited ? 'Translation limit reached' : 'Local backend · ready');
    return;
  }
  busy = true; document.body.dataset.busy = 'true';
  panes[0].setMode('inspect'); updateActionAvailability();
  status('Validating preview…');
  session.traceDeformation({ event: 'previewCommitRequested', accepted_revision: session.state.revision,
    drag_id: panes[0].dragId ?? null, command: session.localPreview.command });
  try {
    const comparison = await session.commitPreview();
    status(comparison && !comparison.passed ? 'Preview disagreed with validation; showing the backend result.'
      : dragLimited ? 'Edit accepted at the translation limit' : 'Edit accepted');
  } catch (problem) {
    session.traceDeformation({ event: 'previewRejected', accepted_revision: session.state.revision, message: problem.message });
    const message = problem.wallRefreshed ? 'Wall updated. Drag again.' : problem.message;
    status(message);
    if (session.state.provider_options) $('edit-hint').textContent = message;
  } finally {
    busy = false; document.body.dataset.busy = 'false';
    panes[0].setMode(mode); updateActionAvailability();
  }
}

const session = new WorkbenchSession({
  fetcher: (path, options) => fetch(path.replace('/api/workbench', api), options),
  onState(state, initial) {
    if (session.localPreview) return; // Keep an unvalidated display separate from accepted replies.
    $('rotation-result').textContent = '';
    if (state.preview_control && state.preview_control.operator_binding_digest !== previewModel?.control.operator_binding_digest) {
      previewModel = new PosePreview(state.vertices_reference, state.faces, state.preview_control, state.source_binding_digest);
    }
    if (initial && state.preview_control) {
      field = state.provider_options ? 'area' : 'movement'; $('field').value = field;
      if (state.provider_options) {
        $('edit-provider').replaceChildren(...state.provider_options.map(({ label, id }) => new Option(label, id)));
        $('learned-controls').hidden = false;
        $('reset-deformation').hidden = true;
      }
    }
    if (initial) {
      const hasRim = Boolean(state.boundary_loop?.length);
      $('view-cut').hidden = $('native-pull-note').hidden = !hasRim;
      if (state.source_case) $('native-case').textContent = `Study CT cohort · ${state.source_case.alias}`;
      if (pressureView) {
        field = 'area';
        $('field').value = field;
        $('pressure-strip').hidden = false;
      }
    }
    if (pressureView) showPressure(state);
    else $('pressure-link').hidden = !state.pressure_available;
    if (initial && !panes.length) {
      for (const pane of ['native', 'sphere']) panes.push(new SurfacePane($(`canvas-${pane}`), pane, {
        hover: (ray, context) => session.hover(ray, context), clearHover: () => session.clearHover(),
        pick: requestSelection,
        centerBoth: async (pending) => {
          const sample = await pending;
          if (!session.pickingSuspended && sample === session.inspection.selected && acceptSample(sample, session.state)) {
            panes.forEach((view) => view.focus(sample));
          }
        },
        deform: (translation) => void deform({ handle_translation: translation }),
        preview: queuePreview,
        previewDraw: (event) => session.traceDeformation(event),
        dragStart: (id) => {
          if (!previewModel) return;
          previewError = null; dragLimited = false;
          session.suspendPicking(true); updateActionAvailability();
          status('Dragging · release to validate');
          session.traceDeformation({ event: 'dragStart', drag_id: id, accepted_revision: session.state.revision });
        },
        dragLimit: (limited) => {
          dragLimited = limited;
          status(limited ? 'Translation limit reached · release to validate' : 'Dragging · release to validate');
        },
        dragEnd: (id, cancelled) => {
          if (previewModel) {
            session.traceDeformation({ event: cancelled ? 'dragCanceled' : 'dragEnd', drag_id: id, accepted_revision: session.state.revision });
            if (cancelled) { cancelPreviewInput(); return; }
            void validatePreview(); return;
          }
          const restore = () => panes[0]?.restoreHandleControl();
          if (session.mutationRunning) void session.mutationRunning.then(restore, restore);
          else restore();
        }
      }));
    }
    const replacingPreview = Boolean(panes[0]?.previewFrame);
    panes.forEach((pane) => { pane.field = field; pane.setState(state, initial); });
    if (replacingPreview) session.traceDeformation({ event: 'acceptedDisplay', revision: state.revision,
      max_native_float32_position_buffer_change: panes[0].lastBufferChange, displayed_faces: state.faces.length });
    panes.forEach((pane) => pane.setInspection(session.inspection));
    $('amount').value = String(100 * state.amount); $('amount-value').value = `${Math.round(100 * state.amount)}%`;
    const canTranslate = state.capabilities?.translate_handle === true;
    $('apply-translation').disabled = !canTranslate;
    $('translation-form').querySelectorAll('input').forEach((input, i) => {
      input.disabled = !canTranslate;
      if (document.activeElement !== input && !panes[0]?.dragging) input.value = String((state.handle.requested_translation ?? state.handle.translation)[i]);
    });
    if (state.capabilities.rotate_handle) {
      const angles = state.amount ? state.handle.endpoint_rotation_degrees : [0, 0, 0];
      $('rotation-form').querySelectorAll('input').forEach((input, i) => {
        if (document.activeElement !== input) input.value = String(angles[i]);
      });
    }
    document.querySelectorAll('[data-axis]').forEach((button) => { button.disabled = !canTranslate; });
    const maximum = state.provider?.maximum_translation_norm;
    const limit = Number.isFinite(maximum) ? ` Travel is limited to ${number(maximum, 4)} source units from the original position.` : '';
    const focusNote = state.provider.geodesic_power ? ' Focused pull fades along the wall. It can produce sharper changes near the handle.' : '';
    $('provider-note').textContent = state.provider_options ? `${state.provider.label}. Pick a handle on either view and drag it on the aorta.${limit}${focusNote} Release checks the edited triangles.`
      : previewModel ? `Local biharmonic edit. Drag a colored arrow at the fixed handle; release to validate.${limit} For a closer view, locate the handle and use Focus point.` :
      canTranslate ? `Drag the fixed magenta handle or enter its displacement.${limit}` : 'The saved edit can be replayed with Amount. A verified live deformation provider is not available yet.';
    if (state.provider_options) $('edit-provider').value = state.provider.name;
    showPull(state); editHint();
    updateActionAvailability();
    legends(state); inspector(session.inspection); status('Local backend · ready'); $('message').hidden = true;
  },
  onPreview(frame) {
    const sequence = ++previewSequence;
    panes.forEach((pane) => { pane.setPreview(frame, sequence); pane.setInspection(session.inspection); });
    $('amount').value = String(100 * frame.amount); $('amount-value').value = `${Math.round(100 * frame.amount)}%`;
    showPull(session.state, frame);
    if (!panes[0].dragging) status('Preview · release Amount to validate');
    inspector(session.inspection);
  },
  onPreviewAccepted(frame, state) {
    let comparison;
    try { comparison = previewAgreement(previewModel, frame, state); }
    catch (problem) { comparison = { passed: false, error: problem.message }; }
    session.traceDeformation({ event: 'previewValidated', revision: state.revision, state_binding_digest: state.state_binding_digest,
      drag_id: panes[0].dragId ?? null, ...comparison });
    return comparison;
  },
  onInspection(inspection) { panes.forEach((pane) => pane.setInspection(inspection)); inspector(inspection); },
  onError: error,
  onTrace: (receipt) => { $('qa-receipt').value = JSON.stringify(receipt, null, 2); }
});

document.querySelectorAll('[data-mode]').forEach((button) => button.addEventListener('click', () => {
  if (pickingHandle) armHandle(false);
  setMode(button.dataset.mode, true);
}));
function setLayout(layout) {
  $('workbench').dataset.layout = layout;
  document.querySelectorAll('button[data-layout]').forEach((item) => item.setAttribute('aria-pressed', String(item.dataset.layout === layout)));
  requestAnimationFrame(() => panes.forEach((pane) => pane.resize()));
}
document.querySelectorAll('button[data-layout]').forEach((button) => button.addEventListener('click', () => setLayout(button.dataset.layout)));
if (pressureView) {
  $('mode-switch').hidden = $('amount-control').hidden = $('edit-toolbar-rule').hidden = true;
  $('reset-deformation').hidden = $('handle-key').hidden = $('handle-key-label').hidden = true;
  $('pressure-link').href = 'workbench.html';
  $('pressure-link').textContent = 'Edit wall';
  $('pressure-link').hidden = false;
  pressureLinks.forEach((link) => link.addEventListener('click', switchPressure));
  $('pressure-peak').addEventListener('click', () => void inspectPressureFace(session.state?.pressure_summary?.peak_face));
  $('pressure-contraction').addEventListener('click', () => void inspectPressureFace(session.state?.pressure_summary?.contraction_face));
  setLayout(window.matchMedia('(max-width: 720px)').matches ? 'native' : 'split');
}
$('inspector-toggle').addEventListener('click', () => toggleInspector());
$('inspector-close').addEventListener('click', () => toggleInspector(false));
$('field').addEventListener('change', () => { try { setField($('field').value); } catch (problem) { error(problem); } });
$('view-cut').addEventListener('click', () => {
  try { panes[0].focusCut(); } catch (problem) { error(problem); }
});
$('amount').addEventListener('input', () => {
  const command = { amount: Number($('amount').value) / 100 };
  $('amount-value').value = `${$('amount').value}%`;
  if (previewModel) { dragLimited = false; queuePreview(command); }
  else void deform(command);
});
$('amount').addEventListener('change', () => { if (previewModel) void validatePreview(); });
$('amount').addEventListener('pointercancel', cancelPreviewInput);
$('reset-deformation').addEventListener('click', () => void deform(originalGeometryCommand()));
$('edit-provider').addEventListener('change', () => void deform({ provider: $('edit-provider').value }));
$('choose-handle').addEventListener('click', () => armHandle(!pickingHandle));
$('focused-pull').addEventListener('click', () => void deform({ focused_pull: !session.state.provider.geodesic_power }));
$('show-before').addEventListener('click', () => void deform(originalGeometryCommand()));
$('show-after').addEventListener('click', () => void deform({ amount: 1 }));
$('saved-pull').addEventListener('click', () => {
  const command = { handle_translation: session.state.saved_handle_translation };
  if (session.state.capabilities.rotate_handle) command.handle_rotation_degrees = [0, 0, 0];
  void deform(command);
});
$('rotate-handle').addEventListener('click', () => {
  toggleInspector(true);
  $('rotation-controls').scrollIntoView({ block: 'nearest' });
  $('rotation-form').querySelector('input').focus();
});
$('view-all').addEventListener('click', () => panes.forEach((pane) => pane.fit()));
$('focus-selection').addEventListener('click', async () => {
  try {
    const sample = await session.waitForInspection();
    if (!sample) { status('Select a point to center both views.'); return; }
    panes.forEach((pane) => pane.focus(sample));
  } catch (problem) { error(problem); }
});
$('clear-selection').addEventListener('click', () => { session.sequence.select += 1; session.inspection.selected = null; session.onInspection(session.inspection); });
$('select-handle').addEventListener('click', () => void requestSelection({ target: 'handle' }));
document.querySelectorAll('[data-axis]').forEach((button) => button.addEventListener('click', () => {
  panes.forEach((pane) => pane.setAxis(button.dataset.axis));
  document.querySelectorAll('[data-axis]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
}));
$('translation-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const values = [...new FormData(event.currentTarget).values()].map(Number);
  if (values.every(Number.isFinite)) void deform({ handle_translation: values }, true);
});
$('rotation-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const values = [...new FormData(event.currentTarget).values()].map(Number);
  if (values.length !== 3 || !values.every(Number.isFinite)) return;
  $('rotation-result').textContent = '';
  const accepted = await deform({ handle_rotation_degrees: values });
  $('rotation-result').dataset.error = String(!accepted);
  $('rotation-result').textContent = accepted ? 'Rotation applied.' : $('status').textContent;
});
$('rotation-form').addEventListener('input', () => { $('rotation-result').textContent = ''; });
$('reload').addEventListener('click', () => window.location.reload());

function animate(time) { panes.forEach((pane) => pane.render(time)); requestAnimationFrame(animate); }
requestAnimationFrame(animate);
updateActionAvailability();
void session.load().catch(error);
