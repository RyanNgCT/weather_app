# Weather Starter themes

This document records the retained theme concepts and their design considerations, alongside Apple, the app's original visual design. Rejected themes have been omitted. The concept table records the proposed direction; it is not a pixel-level specification of the implemented CSS.

## Current availability

The theme selector currently includes **Apple** (default), **Cloud Nine**, **Midnight Observatory**, **Tropical Modern**, **Aurora Glass**, **Coastal Calm**, **Radar Room**, **Soft Clay**, and **Metro Weather**.

Pop Forecast, Paper Cut Sky, Monsoon Ink, and Solar Spectrum remain unimplemented concepts and are not available in the selector.

## Original design: Apple

| Theme | One-sentence description                                                                                                                      | Colour                                                | Typography                                             | Card styling                                               | Layout density                                                                       |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Apple | The original Apple-inspired weather dashboard pairs a blue atmospheric background with translucent panels and prominent temperature readings. | Muted blue gradient, white text, subtle white borders | System sans-serif; lightweight, oversized temperatures | Rounded glass-like panels, translucent fills, soft borders | Medium: compact location sidebar beside a spacious weather header and dashboard grid |

## Retained theme concepts

The retained concepts follow the original order and preserve all six design columns.

| Theme                | One-sentence description                                                                 | Colour                                      | Typography                                 | Card styling                                                        | Layout density                                                |
| -------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------- |
| Cloud Nine           | A bright, airy dashboard that feels like looking through a sunlit window.                | Cloud white, sky blue, soft grey            | Inter; light, oversized temperatures       | White surfaces, soft shadows, generous rounding                     | Low: wide spacing and a prominent weather header              |
| Midnight Observatory | A precise nighttime dashboard inspired by astronomical instruments.                      | Near-black navy, icy blue, amber highlights | Space Grotesk headings; monospace readings | Dark panels, thin borders, subtle instrument markings               | High: compact metrics grid beside forecasts                   |
| Tropical Modern      | A warm, botanical interface suited to Singapore's tropical climate.                      | Ivory, deep palm green, mango yellow        | Manrope; bold temperature figures          | Rounded ivory cards with restrained leaf-shaped accents             | Medium: balanced grid with a generous conditions panel        |
| Aurora Glass         | A luminous interface that places frosted weather panels over flowing atmospheric colour. | Indigo, teal, violet, pale mint             | Sora; lightweight display numerals         | Frosted glass, translucent borders, soft colour glows               | Medium: floating panels with comfortable gaps                 |
| Coastal Calm         | A relaxed weather companion inspired by sand, sea, and open horizons.                    | Sand, seafoam, ocean blue                   | DM Sans; gently rounded headings           | Matte cards, large radii, faint shadows                             | Low: broad horizontal sections and spacious forecasts         |
| Radar Room           | An operational weather console that gives the map and current readings equal priority.   | Graphite, radar green, cyan                 | IBM Plex Mono; uppercase section labels    | Squared panels, fine grid lines, clear status indicators            | High: large map beside tightly arranged data panels           |
| Soft Clay            | A tactile, welcoming dashboard built from warm colours and gently sculpted surfaces.     | Oat, terracotta, dusty rose                 | Nunito Sans; rounded, substantial numerals | Matte cards, soft raised edges, broad corners                       | Low: large tiles and generous internal padding                |
| Pop Forecast         | A playful interface that turns everyday weather into a bold graphic composition.         | Cobalt, lemon, coral, cream                 | Space Grotesk; heavy display figures       | Thick outlines, hard offset shadows, oversized icons                | Medium: asymmetric grid with a dominant conditions card       |
| Paper Cut Sky        | A friendly illustrated dashboard made from layered silhouettes of clouds, sun, and rain. | Powder blue, butter yellow, lavender        | Quicksand headings; DM Sans body           | Layered paper edges, shallow shadows, scalloped accents             | Low: large illustrated header above simple forecast cards     |
| Metro Weather        | A quick-scan forecast board inspired by transit signage and departure displays.          | Off-white, charcoal, route-colour accents   | Atkinson Hyperlegible; tabular numerals    | Flat rectangular panels, strong dividers, coloured location markers | High: aligned forecast rows and a compact location rail       |
| Monsoon Ink          | A contemplative interface inspired by rain-washed landscapes and ink drawings.           | Mist grey, ink blue, muted jade             | Noto Serif headings; Noto Sans readings    | Pale translucent panels, fine borders, subtle ink-wash backgrounds  | Low: flowing vertical sections with ample breathing room      |
| Solar Spectrum       | A crisp dashboard that uses vivid colour bands to distinguish weather measurements.      | Porcelain, charcoal, orange, cyan, violet   | Outfit; bold temperatures and clean labels | Flat white cards with coloured edges and simple gauges              | Medium: consistent tile grid with a full-width forecast strip |

## Shared design considerations

- **Preserve behaviour and data.** Theme changes affect presentation while retaining existing weather data, map interactions, add-location flow, refresh behaviour, and backend API contracts. Radar Room is a visual theme, not a weather-radar data layer.
- **Keep each theme distinct.** Apply the intended palette, typography, card treatment, and layout density together instead of changing colours alone. Low density means more whitespace; high density means compact information groups with readable labels and clear hierarchy.
- **Keep controls accessible and responsive.** Maintain readable text and units, visible focus and selection states, and usable form controls at narrow widths. Coordinate inputs must remain within their columns. Use labels or icons alongside colour cues.
- **Preserve the selector.** Keep the theme selector in the top right and Apple as the default. Selection persists locally; unsupported saved values or unavailable browser storage must leave the app usable.
- **Contain styling changes.** Follow the existing theme-scoped CSS, shared variables, and component hooks so a theme does not change another theme's appearance. Avoid adding empty space above the app solely to accommodate the selector.
- **Keep dependencies purposeful.** Bundle fonts used by available themes and remove packages used only by discarded implementations. Documenting a concept does not require installing its fonts or other packages.
- **Check the complete interface.** Review the sidebar, selected location, conditions, forecasts, metric cards, map and expanded map, add-location form, selector, and loading/error states across desktop and narrow layouts before accepting a theme.

For implementation guidance, see [Frontend and themes](docs/agents/frontend.md) and the [UI validation checklist](docs/agents/testing.md#ui-changes).
