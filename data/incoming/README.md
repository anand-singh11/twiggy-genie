# Competition dataset goes here

Put the official files from the Round 2 brief page in this folder, e.g.

```
data/incoming/restaurants.json   (or .csv)
data/incoming/dishes.json        (or .csv, or a menu file; nested menus inside restaurants also work)
data/incoming/sample_intents.json
```

Then:

```bash
npm run data:inspect              # shows every field, how it is interpreted, and anything left UNMAPPED
npm run db:seed -- --reset        # loads it (set DATABASE_URL first to load your Neon database)
npm run preflight                 # must say "Catalogue is the OFFICIAL dataset"
```

The files are git-ignored by default. If the rules allow redistributing the dataset, delete the `data/incoming/*` line in `.gitignore`
and commit them so judges can reproduce your seed.
