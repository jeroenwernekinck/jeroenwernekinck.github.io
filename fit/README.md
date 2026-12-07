# Fit naar April

Gezinsapp voor Jeroen en Florien: wegen, dagvinkjes, training thuis, weekmenu met boodschappen en een Claude-coach.

- **Frontend:** statische web-app (PWA) in deze map. Zet op je iPhone via Safari → Deel → Zet op beginscherm.
- **Backend:** Supabase-project `fit-naar-april` (eu-central-1).
  - Tabel `docs`: alle gegevens als documenten per gezin, afgeschermd met row level security.
  - `members` koppelt een account aan een gezin en een persoon (`jeroen` of `partner`).
  - Edge function `health-ingest`: ontvangt dagelijks stappen, slaap en gewicht van een iPhone-opdracht (Apple Gezondheid).
  - Edge function `coach`: stuurt gesprekken door naar Groq (gratis, secret `GROQ_API_KEY`), of optioneel de Claude API (`ANTHROPIC_API_KEY`).

`config.js` bevat alleen de publieke Supabase-sleutel; die mag openbaar zijn.
