# Gaming diagnostics boundary

Linux Doctor is a general Linux health checker. A future optional package,
`linux-doctor-gaming`, will own diagnostics that are only meaningful to people
who run Windows games through Proton/Wine or use gaming-specific hardware
stacks. This document records the boundary so that a later move does not break
finding codes, defaults or the core package.

## What is gaming-specific today

| Surface | Current check | Why it is gaming-specific | Migration status |
|---|---|---|---|
| `vm.max_map_count` advice | `max-map-count` (`max-map-count/low`) | The recommended value only matters to Proton/Wine games; the check is already gated on Steam, Lutris, Heroic, Bottles, or a running Proton/Wine process. | Candidate for `linux-doctor-gaming`; **do not move in 0.9.2**. |

Everything else stays in core, even when the copy mentions games:

- `gpu` — driver/rendering health. NVIDIA users get a gaming-oriented rebase
  hint, but the check is also about CUDA, video and desktop rendering.
- `gpu-errors` — kernel GPU resets, VM faults and ring timeouts are general
  hardware/driver diagnostics.
- `gpu-usage` — VRAM/GPU load is useful for compute and desktop work too.
- `processes` — labels Steam as a known memory consumer, but the finding is
  about memory, not gaming.
- `cache` — game launcher caches are one example of large user caches.
- `flatpak`, `firmware`, `updates`, `ostree` — general update and image health.

## Migration rules for a future package

1. **Optional at runtime.** Core must work when `linux-doctor-gaming` is not
   installed. No core check may `import` the gaming package, and no core test
   may require it.
2. **No code or default changes without approval.** Moving `max-map-count`
   must preserve `max-map-count/low`, its default threshold (`maxMapCount:
   1048576`), its `appliesTo` gating and its probe logic. Renaming or demoting
   the code breaks `--ignore-code`, history and support threads.
3. **Use the existing extension contract.** The current Pro loader injects
   `CORE_API` (`run`, `lines`, `num`, `shq`, `defineCheck`, `finding`,
   `TIMEOUT_MS`, …) and expects `{ checks }` from `init()`. A gaming package
   should use the same dependency-injected shape rather than importing core
   file paths. The plugin loader (`~/.config/linux-doctor/checks/`) is for
   trusted local code, not a distribution channel.
4. **No new core dependency.** The package must be independently installable
   and must not become a required dependency of the CLI, desktop app or npm
   package.
5. **Separate evidence.** Gaming recommendations need hardware/Proton
   validation, not only container fixtures. Record real Bazzite/Steam Deck
   cases before promising coverage.

## Compatibility contract

These are the interfaces a future package can rely on today:

- `defineCheck({ id, title, category, appliesTo, premium, skipOnAtomic,
  atomicReason, run })`
- `finding({ severity, code, title, detail, evidence, fix, confidence,
  dedupeKey })`
- `CORE_API` from `src/pro.js`
- the stable finding code and threshold names documented in
  `docs/checks.md` and `docs/configuration.md`
- the support-bundle and JSON report schema (additive changes only)

No implementation work for `linux-doctor-gaming` is part of v0.9.2.
