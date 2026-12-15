# Pega Constellation component library: start-to-finish guide

This guide explains how to get a component from the [Constellation Component Hub](https://pega-component-library-website.vercel.app/#catalog) running in a Pega Constellation case. It combines the site's [Integration Guide](https://pega-component-library-website.vercel.app/#guide) with the commands and file layout in this checkout. The examples use Pega 26.1 and the library's `5.0.4` version. For another Pega release, select its matching branch and tool versions in the website guide before starting.

## 1. Understand the pieces

- **Component Hub:** Browse components and read their code and instructions. It does not install a component into Pega by itself.
- **Local repository:** React/TypeScript source in `src/components/`, plus Storybook, tests, and the Pega builder commands.
- **Storybook:** A local preview at `http://localhost:6006`. It is useful for visual checks but does not prove the component works with real case data.
- **Pega component library:** The build and publish commands package the source and upload a library version to a Pega ruleset.
- **Case view:** In App Studio, add the published component and map its settings to the case's properties. Then run a case to test it.

## 2. Choose the matching version

| Pega Platform | Website's repository branch | Website's component line |
| ------------- | --------------------------- | ------------------------ |
| '23           | `release/1.x.x`             | 1.x                      |
| '24.1         | `release/2.0`               | 2.x                      |
| '24.2         | `release/3.0`               | 3.x                      |
| '25.1         | `release/4.0`               | 4.x                      |
| '26.1         | `master`                    | 5.x                      |

For this checkout, `package.json` requires Node.js 24.x and contains component library version `5.0.4`. Use npm 10 or newer. The local README has an outdated statement about the `master` version line; use the actual `package.json` and the website version selector for this checkout.

## 3. Install the tools

Install [VS Code](https://code.visualstudio.com/download), [Node.js](https://nodejs.org/en/download/), and [Git](https://git-scm.com/downloads). Open a PowerShell terminal in VS Code and check:

```powershell
node -v
npm -v
git --version
```

For this checkout, the first command should show Node 24.x. If the wrong Node version appears, change the installed/selected version before installing dependencies.

## 4. Get the source

For a fresh copy:

```powershell
git clone https://github.com/pegasystems/constellation-ui-gallery.git
cd constellation-ui-gallery
git branch --show-current
```

For Pega 26.1, use the `master` branch. For a different Pega release, check out the matching branch from step 2. Keep the `.git` directory: the Pega component builder uses repository information. A source ZIP without `.git` can cause the misleading error “Git needs to be installed.”

If you already have this project's checkout, use it instead of cloning again:

```powershell
cd 'C:\MY_FOLDER\Infinite_Computer_Solutions\Projects\Pega_CLI\constellation-ui-gallery'
git status --short
```

`git status` shows local changes; do not discard them during setup.

## 5. Install dependencies and open Storybook

From the repository root:

```powershell
npm install
npm run start
```

Open `http://localhost:6006` if the browser does not open automatically. Find the component in Storybook and try its controls. Keep this terminal running while using Storybook; press `Ctrl+C` to stop it. A first install requires network access to the package registry.

## 6. Add or edit a component from the Hub

In the [catalog](https://pega-component-library-website.vercel.app/#catalog), open a component's detail page and its **Code & Files** tab. Copy the source files into one folder under `src/components/`. The folder name must match the component key, such as `Pega_Extensions_SplitFlapText`. Typical files are `index.tsx`, `config.json`, `Docs.mdx`, `demo.stories.tsx`, `demo.test.tsx`, and sometimes `styles.ts`.

The Hub also offers component ZIP downloads. Those can supply component files, but they are not a replacement for cloning the repository when you intend to build and publish from source. When adding a _new_ component, follow [Component_Build_Guide.md](./Component_Build_Guide.md) and register it in `src/component-list.json`. For an existing component, edit its source under `src/components/`; generated bundles are rebuilt by the CLI.

Before using a component, read its `config.json`: it defines where the component appears in Pega and which properties its settings panel can map. A field component and a widget may appear in different pickers. The case must also have suitable properties to map.

## 7. Check the code locally

Run these from the repository root:

```powershell
npm run lint
npm run test
npm run buildAllComponents
```

If lint reports fixable formatting or style issues, run `npm run fix`, review its file changes, and run `npm run lint` again. `npm run fix` can edit many files. Use a focused test during development when appropriate, then run the full suite before publishing.

The website calls `npm run validate` a combined lint/build checkpoint. In **this checkout**, the `validate` script is `custom-dx-components buildComponent`; it is not a substitute for the three separate commands above.

Optional visual test: `npm run build-storybook` creates a static Storybook site. To run `npm run test-storybook`, serve `storybook-static` on port 6006 in one terminal and run the test command in a second terminal. This needs Playwright browser dependencies (`npx playwright install` once).

## 8. Prepare Pega publishing configuration

The account used for publishing needs access to the target Pega application and its component ruleset. The website's guide lists access-group portals and API/administrator roles as possible prerequisites; ask your Pega administrator to check the permissions actually needed for your environment if authentication or publishing returns HTTP 401/403. Do not add broad administrator access solely because it appears in a generic checklist.

Check `tasks.config.json` in the repository root. Its `server-config` identifies the target server, ruleset name/version, authentication grant, OAuth client ID, and redirect URI. This checkout uses the `authCode` grant. Confirm the ruleset version is the one where your application should receive the library. Keep passwords, client secrets, tokens, and private keys out of documentation and commits. The repository README also refers to a `keys` folder supplied by the component builder; follow the CLI's current requirements for your grant type.

## 9. Authenticate, build, and publish

```powershell
npm run authenticate
npm run buildAllComponents
npm run publishAll
```

Complete the Pega sign-in in the browser if authentication opens one. If it does not, inspect the terminal for the authorization URL or error and check the configured redirect URI and browser access. A successful publish prints a success message with the library version and target ruleset. Keep that output as your evidence of what was uploaded. Publishing updates Pega server rules; it does not automatically add a widget to every case view.

If you are using a prebuilt [RAP release](https://github.com/pegasystems/constellation-ui-gallery/releases) instead of source, use your organization's Pega import process. That is a different path from the local `authenticate`/`publishAll` commands.

## 10. Put the component in a case type

1. Sign in to the Pega application in **App Studio**.
2. Open **Case Types** and select the case type.
3. Open **UX** and choose the view where the component belongs (for example, Create, an assignment view, or Details).
4. Click **Add** and find the published component in the relevant widget or field picker. Add it to the view.
5. Click the component's **settings** gear. Map each setting to the intended case property and set any required text options.
6. Save the view, then save the case type. If Pega indicates checkout or application changes, complete the normal save/check-in workflow used by your team.

The settings panel contains the _mapping_, not the uploaded case value. For example, Profile Card's **Name** setting can point to a customer-name property. Its **Attachment property** setting can point to a case property that holds a file attachment reference; an image category alone is a separate way of finding an attachment, not an explicit property mapping.

## 11. Run a real case

1. Start a **new test case** through the same portal your users will use.
2. Enter values in the mapped fields. For attachment components, upload a supported image/file at the step that collects it.
3. Submit the assignment and move through the next stage. Return to the view containing the component.
4. Check the displayed values against the case data. For the Profile Card, verify name, status, and image independently.
5. Refresh or reopen the case to check that values survive a reload. If the component is meant to work in both App Studio preview and Web Portal, test both.

For diagnosis, Pega's **Clipboard** shows runtime pages such as `pyWorkPage` for the current case/thread. Search for the exact property name, then follow embedded pages or attachment references. The Clipboard is a runtime view, not a direct database table. The uploaded file may be stored as a separate attachment record, while the case holds a reference to it.

## 12. Troubleshooting

| Symptom                                       | Checks                                                                                                                                                                                             |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “Git needs to be installed”                   | Run `git --version` and confirm `.git` exists in the repository root. Clone with Git for a clean setup.                                                                                            |
| Node or build version error                   | Compare `node -v` with `package.json` (`24.x` here) and confirm the branch matches the Pega release.                                                                                               |
| Lint fails                                    | Read the first error, fix the source, and rerun `npm run lint`. Use `npm run fix` only after reviewing the scope of its edits.                                                                     |
| Authentication fails or browser does not open | Check the configured server, OAuth client, grant, redirect URI, session expiry, and CLI output. Ask an administrator to check access if HTTP 401/403 remains.                                      |
| Publish succeeds but component is missing     | Confirm the library version and ruleset in the success output; check that the application includes that ruleset. Refresh App Studio and use the correct picker for widget versus field components. |
| Component appears but has empty values        | Open its settings, map the correct case property, save the view/case type, and test with a case that contains data.                                                                                |
| Image is missing                              | Confirm an image was uploaded and saved, the attachment property or category matches the component setting, and the case can access that attachment. Test after reopening the case.                |
| Works in Storybook but fails in Pega          | Storybook uses sample data. Check browser console/Network, the Pega view configuration, runtime property values, and the component's PConnect/PCore integration.                                   |
| Case stage becomes blank                      | Check the specific assignment view and field mappings for that stage; use Pega logs and browser errors to identify the failing component or rule.                                                  |

## 13. Quick command reference

| Command                      | Purpose                                                    |
| ---------------------------- | ---------------------------------------------------------- |
| `npm install`                | Install project dependencies.                              |
| `npm run start`              | Run Storybook on port 6006.                                |
| `npm run lint`               | Check formatting, styles, types, package order, and code.  |
| `npm run fix`                | Apply available automatic fixes; review changes afterward. |
| `npm run test`               | Run Jest unit tests.                                       |
| `npm run buildAllComponents` | Build all components.                                      |
| `npm run authenticate`       | Authenticate the builder with Pega.                        |
| `npm run publishAll`         | Publish the component library.                             |

## References

- [Constellation Component Hub catalog](https://pega-component-library-website.vercel.app/#catalog) and [Integration Guide](https://pega-component-library-website.vercel.app/#guide)
- [Official Pega Constellation UI Gallery repository](https://github.com/pegasystems/constellation-ui-gallery)
- [Pega DX component project setup](https://docs.pega.com/bundle/constellation-dx-components/page/constellation-dx-components/custom-components/initialize-project.html) and [CLI reference](https://docs.pega.com/bundle/constellation-dx-components/page/constellation-dx-components/custom-components/command-line-references-constellation-dx-components.html)
- Local [README.md](./README.md), [package.json](./package.json), and [Component_Build_Guide.md](./Component_Build_Guide.md)
