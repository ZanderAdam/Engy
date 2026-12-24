---
title: Mod skill and remaining apps
status: planning
---

# Plan: M4 Mod skill and remaining apps

## Overview

An `engy:mods` skill makes and checks mods. The gallery and the FX sheets become mods, and the feature docs record the contracts. Requirements are FR-4.1 to FR-4.5 in `../spec.md`. Boundary: no mod store.

## Codebase Context

- `plugins/engy/skills/actions/`: the closest existing skill
- `docs/system/features/`: feature docs, which only `/engy:feature-docs` and `engy:feature-author` write

## Task Group Sequencing

- **TG1** depends on M3. Its tasks touch different files and can run in parallel.

## TG1: Skill, apps and docs

1. **`engy:mods` skill:** `plugins/engy/skills/mods/` [NEW]. FR-4.1, 4.2, 4.3
2. **Gallery mod:** `.engy/mods/gallery/` in the shared tools repo, scope `global`. FR-4.4
3. **FX sheets:** `SpaceCorsair/.engy/mods/fx/`. FR-4.5
4. **Feature docs:** new areas for mods and game feedback, with tagged tests

## Out of Scope

- Permissions, sharing
