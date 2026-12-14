# Draft replies (not posted)

Prepared for maintainer review. Nothing here has been posted.

## #7 "Is there a way to install the dependencies without updating the package.json file?"

> Thanks for the report, and sorry for the very late answer.
>
> In 1.x, `ni` always changed `package.json` and `package-lock.json`: it ran `npm install` and then
> `npm install --save` for every import it could not find in `dependencies`. There was no read-only mode.
>
> 2.0 (released as `better-npm-install@2.0.0`, command `bni`) splits this in two:
>
> - `bni check` only reads. It reports imports missing from the `package.json` that owns the code and changes no
>   files, makes no network requests, and installs nothing.
> - `bni fix` adds a missing package to one `package.json`, and only after you confirm.
>
> For your branch-switching case, installing what the current branch's lockfile already declares is the package
> manager's job (`npm ci` / `pnpm install --frozen-lockfile`); bni no longer tries to do that. If a branch imports
> something it never declared, `bni check` will tell you which package and which file, without touching your
> manifests.
>
> Closing this now that 2.0.0 is out. Feel free to reopen if something is missing.

## #2 "Is there a way to do global install of packages?"

> Sorry for the long silence. Global installs are out of scope for bni and stay that way in 2.0: bni only looks at
> what a project's code imports and which `package.json` should declare it. For global tools, use
> `npm i -g <pkg>` or `pnpm add -g <pkg>` directly, or `npx <pkg>` to run one without installing it.
>
> Closing as out of scope; feel free to reopen if I misunderstood the request.

## #8 "XSS in indicatorsFile parameter"

Review before replying: the issue body asks how to get `library.js` 1.13 from TradingView's `charting_library`
(it links to tradingview/charting_library#3210). It does not mention ni, better-npm-install, an
`indicatorsFile` parameter, or any code in this repository, and this repository has no such parameter. It
appears to be filed in the wrong repository. No impact on ni found.

> Hi, this repository is `ni` / `better-npm-install`, a tool for missing package.json dependencies. It has no
> `indicatorsFile` parameter and is not related to TradingView's charting library, so I can't help with
> `library.js`. The TradingView charting library repository is the right place to ask. Closing this here.
