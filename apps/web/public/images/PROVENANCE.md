# Local Food Image Provenance (`apps/web/public/images`)

The official Twiggy Genie catalogue (`data/raw/dishes.json`) contains no photography. Every raster image in this folder is an original AI-generated editorial photograph created during Phases 5A / 5A.1 via Antigravity (`image-generator` / `gemini-nano-banana-3`) with consistent warm matte ceramicware, soft natural daylight, and warm linen surfaces. Zero copyrighted scrapes or unstable external image CDNs are used.

## Active Photorealistic Assets (13 JPGs)

| File                       | Mapped Catalogue Families (`data/raw/dishes.json`)                                       |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| `auth-hero.jpg`            | Auth split-screen hero (Indian dining spread)                                            |
| `dosa.jpg`                 | Masala Dosa, Mysore Masala Dosa                                                          |
| `medu-vada.jpg`            | Medu Vada                                                                                |
| `paneer-butter-masala.jpg` | Paneer Butter Masala                                                                     |
| `kadai-paneer.jpg`         | Kadai Paneer, Chilli Paneer                                                              |
| `biryani.jpg`              | Hyderabadi Chicken Biryani, Veg Dum Biryani, Egg Biryani, Paneer Biryani, Mutton Biryani |
| `chole-bhature.jpg`        | Chole Bhature                                                                            |
| `pav-bhaji.jpg`            | Pav Bhaji                                                                                |
| `fried-rice.jpg`           | Schezwan Fried Rice, Egg Fried Rice                                                      |
| `thali.jpg`                | Veg Thali, Veg Thali (Coastal)                                                           |
| `chaat.jpg`                | Sprouts Chaat, Bhel Puri, Pani Puri                                                      |
| `dessert.jpg`              | Gulab Jamun, Rasmalai                                                                    |
| `seafood.jpg`              | Crab Masala, Fish Fry, Prawn Curry                                                       |

## Honest Unmapped Families & Quota Note

Additional image generation requests for `Idli Sambar`, `Veg Hakka Noodles`, and `Quinoa / Paneer Tikka Salad` encountered `HTTP 429 RESOURCE_EXHAUSTED` (model capacity exhausted; reset reported ~4h17m). Remaining unphotographed families intentionally return `null` from `resolveDishImage()` and render a cohesive, theme-aware neutral category card with a Lucide icon instead of mismatched photographs or flat cartoon SVGs.

_(Legacy Phase 5A SVGs remain unused in `apps/web/public/images/` for audit continuity and can be removed in final cleanup once remaining photos are generated.)_
