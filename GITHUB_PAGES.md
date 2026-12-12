# GitHub Pages

The separate static Astro target publishes a product landing page and download instructions. It does
not host or run the self-hosted review app.

## Preview locally

Use Node.js 22:

    npm ci
    npm run pages:dev

With the default base path, open /know-your-code/ on the local Astro dev server.

Build and preview the output:

    npm run pages:build
    npm run pages:preview

The page lives in site/, uses astro.pages.config.mjs, and writes to dist-pages/. It reuses the
existing app tokens, button styles, fonts, and synthetic workbench image. The regular npm run build
and npm run dev commands continue to target the review app.

The default GitHub Pages path is /know-your-code at https://zeshangit.github.io. Set
KYC_PAGES_SITE and KYC_PAGES_BASE when building for another account or repository.

## Enable the manual workflow

1. Push .github/workflows/pages.yml to the repository's default branch.
2. In GitHub, open Settings → Pages and set Build and deployment → Source to GitHub Actions.
3. Open Actions → Publish landing page → Run workflow, select the default branch, and run it.
4. When the run completes, open https://zeshangit.github.io/know-your-code/.

The workflow runs only when started manually. Run it again from Actions to publish later landing-page
changes. It runs npm ci and npm run pages:build, then deploys only dist-pages/. Python setup is not
needed for this target.

The static page links to the existing Know Your Code alpha.3 prerelease:
https://github.com/ZeshanGIT/know-your-code/releases/tag/v0.1.0-alpha.3.

References: [GitHub Pages custom workflows](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
and [Astro GitHub Pages guide](https://docs.astro.build/en/guides/deploy/github/).
