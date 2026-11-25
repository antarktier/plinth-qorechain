# Plinth trading terminal design

The utility bar keeps the network and wallet controls together. The primary column contains the trade ticket and escrow balances. The inspection column contains the order book, batch settlement, live activity when events arrive, and PQC verification. On phones, both columns stack in that reading order.

The visual direction is low energy, varied rhythm, and no decorative motion. The load-bearing Plinth mark, horizontal rules, and right-angle settlement paths share a geometry. The trade action gets the strongest emphasis in its column. The inspection column gives the order book and settlement diagram room for their data.

## Nielsen’s usability heuristics

| Heuristic                                       | Implementation                                                                                                                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Visibility of system status                  | The network selector, wallet address, solver feed status, and signing, verification, and settlement progress show what is happening.                                                     |
| 2. Match between system and real world          | Sell asset, minimum buy, limit price, deposit, and withdrawal use trading terms. The directed ring labels debits and credits.                                                            |
| 3. User control and freedom                     | Reset ticket, disconnect wallet, clear filters, and cancel settlement confirmation return control to the trader.                                                                         |
| 4. Consistency and standards                    | The same labeled controls, numerical alignment, and keyboard conventions apply to Diana and Anvil.                                                                                       |
| 5. Error prevention                             | The ticket checks the pair, precision, deadline, and nonce before signing. Escrow checks the amount and available balance. Settlement confirmation explains that fills are irreversible. |
| 6. Recognition rather than recall               | Asset units accompany amounts and fees. The ticket displays sell escrow and the derived limit price.                                                                                     |
| 7. Flexibility and efficiency                   | Fill unused nonce checks the pool and chain. Status tabs, market filters, and section links shorten common tasks.                                                                        |
| 8. Aesthetic and minimalist design              | Setup prompts replace blank tables. Quotes, transaction references, verification fields, and the feed appear when they have information.                                                 |
| 9. Recognize, diagnose, and recover from errors | Inline validation names the constraint. Duplicate nonce errors point to the nonce action. Solver and chain failures have separate alerts.                                                |
| 10. Help and documentation                      | Setup prompts identify the next action. Terminal documentation covers Anvil setup, Diana configuration, and the trading walkthrough.                                                     |

## ISO standards

| Standard      | Implementation                                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ISO 9241-11   | The Anvil browser test measures task completion from wallet connection through signing, settlement, verification, and escrow changes. Quotes, nonce fill, and filters reduce effort. Satisfaction still needs trader feedback.  |
| ISO 9241-110  | Task order, explicit labels, and token units support learning and expectations. Labelled controls and tabs, reset, validation, cancellation, and trader and filter selection support control, recovery, and individual choices. |
| ISO 9241-112  | Headings and tonal surfaces separate tasks. Numbers align in tables, textual statuses accompany color, and empty records stay hidden.                                                                                           |
| ISO 9241-210  | The design follows two user tasks, placing orders and inspecting execution. The seeded Anvil workflow gives reviewers a repeatable scenario for evaluating both.                                                                |
| ISO 9241-220  | Versioned tokens, reusable UI primitives, a documented workflow, and CI browser checks support repeatable review.                                                                                                               |
| ISO/IEC 25010 | Foundry, unit, and browser tests cover protocol behavior. Semantic controls and axe checks address accessibility. Shared tokens and separate ticket, market, and account components support maintenance.                        |

## Content standards

| Guidance                                                            | Implementation                                                                                                                                        |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| GOV.UK Content Design                                               | Each pane supports a task. Empty and setup states explain what populates the view or unlocks the feature.                                             |
| GOV.UK Writing for User Interfaces and Content Style Guide          | Labels, headings, and actions use sentence case. Proper nouns and technical identifiers such as QoreX and ML-DSA-87 keep their spelling.              |
| GOV.UK Design System Buttons and Headings                           | Actions name their object, as in “Sign and submit order”. Trading terminal is the page heading, panes are level two, and Solver quote is level three. |
| Federal Plain Language Guidelines and 18F Content Guide             | Short, active sentences lead with the action or result. The confirmation states the consequence before the trader commits.                            |
| Microsoft Writing Style Guide and Google Developer Docs Style Guide | The UI and walkthrough use the same action names. “Verify signature” names the task directly. The guide explains what the Anvil mock checks.          |

## Accessibility, mobile, and internationalization

| Guidance                             | Implementation                                                                                                                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| WCAG 2.2 AA, 1.3.1                   | Header, navigation, main, section, and footer landmarks define the page. Inputs have associated labels, and the pair selector uses a fieldset and legend. Ledger tables have scoped headers and a caption or accessible name. Field descriptions link balances and validation. |
| WCAG 2.2 AA, 1.3.2 and 2.4.6         | Ticket and escrow precede market inspection in the DOM and on mobile. Pane headings name their tasks. Order inspection controls include pair, nonce, and trader in their accessible names.                                                                                     |
| WCAG 2.2 AA, contrast and focus      | Normal text targets 4.5:1. Large text, control borders, and focus indicators target 3:1. Concrete grey is decorative. The cobalt focus outline is 2px with a 2px offset.                                                                                                       |
| WCAG 2.2 AA, 2.5.8, WAI-ARIA and APG | The skip link moves focus into main. Radix tabs support arrow keys and expose selected states and associated panels. Scroll regions are keyboard focusable. Status and alert roles announce changes. Action targets meet the 24px minimum.                                     |
| W3C and BBC mobile accessibility     | The 390px layout stacks in DOM order. Tables and the ring scroll within their panes. Inputs use 16px text and appropriate input modes. Touch controls are generally 48px high, table links reach 44px on phones, and control groups have at least 8px gaps.                    |
| W3C internationalization             | The page declares English and uses logical alignment. Byte counts and token amounts use grouped tabular digits. Token amounts show up to six fractional digits, with exact values in titles and accessible text.                                                               |

Chromium checks the Anvil flow, keyboard entry and tabs, zero serious or critical axe violations for WCAG 2.0, 2.1, and 2.2 A and AA tags at 1440×1000 and 390×844, and no horizontal page overflow. Full conformance evaluation also requires manual assistive-technology and device testing.

## Platform and visual hierarchy

- **Apple HIG and Material Design 3** inform touch sizing and interaction feedback. Native inputs and confirmation keep behavior familiar. White and tinted surfaces separate task groups. Text, outlines, and tonal changes mark interactive states.
- **NN/g visual hierarchy, five principles of visual design, and information architecture** inform scale, contrast, alignment, proximity, and similarity. The page title anchors the workspace. Columns follow the tasks, headings align with their forms, and section navigation follows the trading sequence. Order book numbers align for comparison. The ring pairs direction with a labeled legend and conservation table.

## Tokens

The shared terminal picker follows the [WAI-ARIA APG select-only combobox pattern](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/) with a labelled listbox. Tab reaches the trigger, Enter or Space opens it, and arrows, Home, End, and typeahead move through options. Enter commits the choice and Escape closes the list without changing the selection. The chevron marks the popup control and a check marks the selected option. The 48px trigger and top-layer menu use 4px corners, the control border, and cobalt focus and selection tokens. The popup flips or scrolls to fit the viewport.

The source of truth is [app/src/tokens.css](app/src/tokens.css).

| Role               | Values                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Palette            | Graphite #171717 for text, lime white #F4F3EF for the canvas, white #FFFFFF for surfaces, and #ECEAE3 for tonal pane headers.                                                               |
| Rules and controls | Concrete #A3A39E for decorative rules, #D8D6CF for internal dividers, #777771 for control boundaries, and graphite #50504A for secondary text.                                              |
| Accent and status  | Cobalt #2547C7 for primary actions and focus, #1A359D for primary hover, and #EBEFFF for selected controls and quotes. Error #A02522 and success #24613C accompany textual status.          |
| Typography         | Inter for labels, headings, and actions. IBM Plex Mono with tabular numerals for amounts, times, and identifiers. Body and input text use 16px, with 14px supporting labels and table text. |
| Spacing            | 4px base grid. 8px between controls, 12px for compact groups, 16px pane interiors, and 24px between desktop columns.                                                                        |
| Radii              | --radius-none (0px) for financial grids and structural rules, --radius-xs (2px) for inline identifiers and indicators, and --radius-sm (4px) for controls and panes.                        |
