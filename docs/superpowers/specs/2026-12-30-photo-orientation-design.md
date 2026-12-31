# Automatic photo turning and an orientation dataset (2026-12-30)

Approved by Sam in chat, 2026-12-30.

## Why

Sideways and upside-down photos reach listings. Only EXIF orientation is applied; anything else needs a person or an agent to notice. Sam may later train a model on his own photos.

## Goals

- Photos prepared for an item (New listing page and the agent's `cut_photos`) are turned upright automatically, before the cut.
- Every saved item adds its originals and their final turn to a dataset on disk.

Not goals: levelling slight tilt, training a model, turning photos already on saved items, a setting to switch it off.

## Approaches

Measured on 92 inventory photos, 9 needing a turn:

- **tinylens/image-orientation-small** (Apache-2.0, int8 ONNX, 22 MB), turning only at 80% confidence or more: 90 right, 7 fixed, 0 wrongly turned. **Chosen.**
- tinylens base, same rule: 87 right.
- Claude Sonnet, one call per item: 85 right.

The test is small and the cutoff was picked on the same data.

## Design

- Turning happens as photos are loaded into a prep. It uses the same turn the buttons use, so the buttons and `adjust_photo` undo it. A turn below 80% confidence is not made.
- If the model is missing or fails, photos load unturned. Loading never fails because of it.
- Dataset: on saving from a prep, each upright original is copied to `orientation-set/` in the app's data folder, named by its content hash, with one JSON record: final turns, the model's guess and confidence, and whether a person or agent turned it. Saving the same photo again replaces its record. A miss nobody corrected is recorded as upright, so training must allow for some wrong labels.
- The dataset stays when an item is deleted.

## Left to the builder (Claude's calls)

- The model runs in Resell Agent with `onnxruntime-node`, so it works without ComfyUI.
- It is downloaded once from a pinned revision into the app's data folder and checked by SHA-256.
