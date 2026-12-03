# AI Voice Coach

A web page where you talk to an AI coach. It answers out loud, and if you start talking, it stops and listens.

## How it works

- Speech to text: the browser's Web Speech API (`SpeechRecognition`), running continuously with interim results.
- Brain: Google Gemini (`gemini-3.5-flash-lite`) through the Interactions API, called from a small serverless route so the API key never reaches the browser.
- Text to speech: the browser's built-in `speechSynthesis`.
- The full conversation is shown on screen. The browser keeps the conversation as Interactions API steps and resends them every turn (`store: false`), so the coach remembers context and the history can be edited when you interrupt.

The app is a small state machine:

    idle --Start--> listening --final transcript--> thinking --reply--> speaking
                        ^                              |                   |
                        |------- you start talking ----+-------------------|
                        |                  (abort request / cancel voice)  |
                        |--------------- speech finished ------------------|

## Interrupting

The microphone stays on while the coach talks. As soon as recognition returns speech of 3+ characters during the `speaking` or `thinking` state:

1. `speechSynthesis.cancel()` stops the voice.
2. The in-flight Gemini request is aborted with `AbortController`, so a stale reply never plays.
3. The coach's `model_output` step in history is rewritten to only the part it actually said, followed by `[interrupted]`, and marked in the UI. Thought steps are left untouched because their signatures must be resent unchanged.

## Project structure

    ai-voice-coach/
    ├── public/
    │   ├── index.html     page: Start button, status, chat log
    │   ├── style.css      styling
    │   └── app.js         state machine, recognition, speech, interruption
    ├── api/
    │   └── chat.js        serverless route that calls Gemini
    ├── server.js          local dev server (serves public/ and /api/chat)
    ├── package.json
    ├── .env.example
    ├── .gitignore
    └── README.md

## Run locally

Needs Node 20+ and Chrome or Edge.

1. Get a free API key at https://aistudio.google.com.
2. Copy `.env.example` to `.env` and paste the key.
3. Run `npm run dev` and open http://localhost:3000.
4. Press Start, allow the microphone, and talk. Use headphones.

## Deploy to Vercel

1. Push this repo to GitHub and import it in Vercel.
2. Add `GEMINI_API_KEY` under Project Settings, Environment Variables.
3. Deploy. `public/` is served as static files and `api/chat.js` becomes `/api/chat`.

## Design decisions

- Backend proxy: a Gemini key in frontend code would be public once pushed. The route in `api/chat.js` keeps it in an environment variable.
- Built-in voice instead of ElevenLabs: free, no network delay before speech starts, and no character quota. A hosted voice would sound better but the free tier is only a few minutes of audio per month.
- Send delay: after you stop talking, the app waits 800 ms before sending, so a short pause mid-sentence does not split your turn.
- Stateless Interactions API: server-side history (`previous_interaction_id`) cannot be edited, and the interruption feature needs to rewrite what the coach said.
- Minimal thinking: `thinking_level: minimal` keeps latency low for voice. Thinking tokens count toward `max_output_tokens`.
- Short replies: the system prompt asks for 1 to 3 spoken-style sentences, which keeps the voice responsive.

## Known limits

- Chrome and Edge only. Firefox has no speech recognition.
- Echo: without headphones the mic can hear the coach and trigger a false interruption. The 3-character minimum helps a little; headphones fix it.
- Voice quality depends on the voices installed in your OS and browser.
- Speech recognition in Chrome sends audio to Google's servers.