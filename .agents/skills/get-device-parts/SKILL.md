---
name: get-device-parts
description: Research a commercial laundry device or one brand's series for LaundroCat. Add verified units, manufacturer image references, service documents, and model-specific SKU, system, type, and diagram evidence. Use for catalog and parts research, not repair instructions or parts purchasing.
---

# Get device parts

Work from the LaundroCat repository. Use the exact catalog brand, series, category, and model number already present where possible. Start with the requested brand or device. For a backlog request, read `data/device-research/progress.json` and finish one bounded brand or manual slice before moving on.

1. Locate the manufacturer's model list, exact-model parts breakdown, and technical documentation. Prefer dated OEM manuals, spec sheets, and manufacturer product pages. Supplement with authorized distributor copies or documented service archives when primary references are unavailable. Check the model, market, voltage, serial limits, and document revision. A common brochure is not evidence of common fitment.
2. Read the complete diagram and table for the section being collected. Match each SKU to its exact column and callout. Keep SKU punctuation and leading zeroes. Record the system at the assembly level and choose a concise part type, such as bearing, seal, gasket, belt, screw, or control board. Write factual descriptions in your own words. Skip rows with unconfirmed applicability and record the reason.
3. Use page-level HTTPS references for drawings and parts. Label an exploded diagram as a diagram and a family image as a family image. Set a local image path only for an exact, approved or licensed image. Keep unresolved images empty and do not generate machine-specific product or part images.
4. Add reviewed JSON to `data/device-research/`, one file per brand. Match the format below and run `npm run import:catalog -- data/device-research/<brand>.json` against local MariaDB, then verify model pages and parts. Deployment is a separate authorized operation.
5. Update the progress file with the brand's researched series, reviewed pages or assemblies, and the next specific source. Use complete-part coverage only after reconciling all illustrated sections and variant notes in the applicable revision. Report indexed models, verified parts, source images, and remaining scope.

Model keys are `slug`, `number`, `name`, `brand`, `series`, `category`, `summary`, `attributes`, and `source`. A source has `url`, `title`, and `verifiedOn`. Optional keys are `image` (a source plus optional approved `assetPath`), `documents` (sources plus `kind`), and `parts`.

A part has `number`, `name`, `description`, `system`, `type`, and its page `source`. Use `quantity: null` when no quantity is stated. Use `serialFrom` and `serialTo` only for sourced bounded applicability. Record revision or variant constraints in `applicationNote` and set `kitEligible: false` whenever a part is conditional or the source is insufficient for kit quantities or fitment. Attach an `image` only if it is an individual confirmed reference. Use a separate `diagram` source for an assembly drawing tied to the exact fitment.
