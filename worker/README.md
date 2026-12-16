# Estimate helper (Cloudflare Worker)

The "Just tell me what you want" box on the price calculator sends the client's
words (and an optional photo) here. This Worker asks Workers AI to map them onto
the salon's price list and returns item ids. The page does the arithmetic and
shows the breakdown. The model never sees a total and never invents a price.

The price list is not stored in this file. The page sends the same list it
renders, so there is one source of truth: the calculator data block in
`index.html`.

## Deploy it (Cloudflare dashboard)

1. Sign in at https://dash.cloudflare.com
2. Workers & Pages, then Create, then Worker. Name it `tena-estimate`, then Deploy.
3. Edit code, select everything in the editor, delete it, and paste the whole of
   `worker.js` from this folder. Then Deploy.
4. Open the Worker's Settings, find Bindings, then Add binding, then Workers AI.
   Set the variable name to `AI` exactly, and save.
5. Copy the Worker URL shown at the top of its page, it looks like
   `https://tena-estimate.your-name.workers.dev`.

Test it: open `<worker-url>/health` in a browser. It should answer
`{"ok":true,"service":"tena-estimate",...}`.

## Switch it on in the site

Edit `estimate.json` in the site root so it reads:

    { "api": "https://tena-estimate.your-name.workers.dev" }

Commit that file. The panel stops saying "Coming soon" and starts answering.
Set `"api": ""` again to switch it off.

## Free tier

Workers AI includes 10,000 neurons a day on the free plan, which is roughly a
hundred or more estimates a day at this model's price. When the daily limit is
reached the Worker answers with a clear message and the page tells the client to
use the calculator instead. Nothing breaks and nothing is charged.

## Deploy with wrangler instead

    npm i -g wrangler
    wrangler login
    wrangler deploy

`wrangler.toml` already declares the `AI` binding.
