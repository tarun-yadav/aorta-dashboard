# Application maintenance

Vite is pinned in package.json and the lockfile. Use `npm ci` for installation,
`npm run check` for fixture generation, tests, source safety audit, and build, and
`npm audit --audit-level=high` for the current advisory check. CI also runs these
checks, with pinned Actions and read-only permissions. The public-source audit
rejects generated output; run `npm run clean:generated` before auditing after a build.

## API documentation

All 37 previously flagged export boundaries now have JSDoc. Their contracts
state input/output layout, index conventions, mutation, I/O and failures where
those affect use. The STL parser and explicit subprocess adapter retain their
existing documentation. Source comments use spare scientific prose; a display
label supplies no physical validation merely by sounding plausible.

Review new exports under the same standard. Document shared-array ownership,
selection denominators and the distinction between catalog declarations and
verified artifacts. Every normalization or estimator needs its measure, units,
frame and approximation limits. Private presentation callbacks need explanation
when their behavior is difficult, not ceremonial comments repeating their names.

The contracts also expose current limits. Display validation checks representation,
not manifold geometry. Manifest adaptation removes selected path fields and
preserves arbitrary metadata. Cache placement uses lexical containment rather
than resolved symlink containment. These helpers serve a trusted local preview;
shared-service deployment requires a separate security design. The archived
field/display schema still requires its own validated adapter for current map
outputs.
