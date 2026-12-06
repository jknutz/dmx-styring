## DMX-styring

Styrer det lokale DMX-program (DMX-styring) over HTTP.

**Opsætning:** Skriv IP-adressen på den PC, der kører DMX-styring (`127.0.0.1` hvis det er samme PC), og porten (standard `8080`).

**Handlinger:** Start scene, tænd/sluk scene, sluk alt, master, blackout, lampe-lysstyrke og lampe-farve.

**Effekter:** start/stop/skift en effekt og "stop alle". Feedback "Effekt kører" og en preset-knap pr. effekt under *Effekter*.

**Feedback:** Scene aktiv, effekt kører, blackout aktiv, lampe tændt.

**Variabler:** `master`, `blackout`, `active_scene`, `active_scene_name`, `scene_<n>_name`, `fixture_<id>_intensity`.

**Presets:** Under *Presets → DMX-styring* ligger en færdig knap til hver scene, med navn og farve.
Har du lavet nye scener, dukker de op af sig selv.
