# React Bits components used by Harbor & Pine

Copied unmodified from the public React Bits repository (`DavidHDev/react-bits`, `src/ts-default`), which is the library's documented copy-and-paste distribution:

| File | Source | Used for |
|---|---|---|
| `Aurora.tsx` + `Aurora.css` | `Backgrounds/Aurora` | canopy light on the login page and the empty chat state (`components/Canopy.tsx`) |
| `SpotlightCard.tsx` + `SpotlightCard.css` | `Components/SpotlightCard` | hover lighting on the suggested questions (`components/EmptyState.tsx`) |

Neither component needs an extra npm dependency (Aurora is plain WebGL2; SpotlightCard is plain React and CSS). Both are free, public components (not React Bits Pro). The license (MIT + Commons Clause) permits use inside an application; the components themselves must not be sold or redistributed, so this folder is not a published package.
