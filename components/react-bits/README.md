# React Bits components used by Harbor & Pine

Copied from the public React Bits repository (`DavidHDev/react-bits`, `src/ts-default`), which is the library's documented copy-and-paste distribution:

| File | Source | Used for |
|---|---|---|
| `Aurora.tsx` + `Aurora.css` | `Backgrounds/Aurora` | the atmospheric light layer of the living background on the login page and the chat (`components/atmosphere/Atmosphere.tsx`) |

Aurora needs no extra npm dependency (plain WebGL2) and is a free, public component (not React Bits Pro). The license (MIT + Commons Clause) permits use inside an application; the component itself must not be sold or redistributed, so this folder is not a published package.

Evaluated and not used: Particles, Silk and Waves (each needs `ogl` and a second WebGL context; the project uses one WebGL effect only), FadeContent/AnimatedContent (gsap), BlurText/SplitText (motion/gsap), SpotlightCard (tried; replaced by the local glass chip styling). Particles, the entrance reveals and the word-by-word heading are implemented with local CSS instead.
