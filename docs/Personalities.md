# Personality, verbosity and user details

Personality and verbosity are global response-style instructions. They are separate from the visual theme and from each other: personality controls voice and tone, while verbosity controls how much detail Avi includes. The optional User details provide additional context about you.

## Available personalities

Open **Settings → Personalization → Personality** and choose:

- **None** — default; use only Avi base instructions;
- **Candid** — direct, encouraging, and concrete;
- **Cynical** — critical and dryly sarcastic without hostility;
- **Friendly** — warm, collaborative, and honest;
- **Pragmatic** — concise, factual, and technically focused;
- **Quirky** — playful and imaginative without losing precision.

## Available verbosity levels

In the same **Personality** tab, set **Verbosity** to:

- **Low** — terse UX, minimal prose, and only the context needed to act;
- **Medium** — default; balanced detail for clear, actionable answers;
- **High** — thorough responses suited to audits, teaching, and hand-offs, without repetition or filler.

## User details

In the same **Personality** tab, the **User** section has four optional, free-text fields:

- **User name**;
- **User profession**;
- **User location**;
- **User preferred language**.

Use open values you are comfortable sharing with model providers, such as a first name or nickname, a general profession, a country or region, and a language. Do not enter sensitive data, including government identifiers, financial information, credentials, health information, or a precise home address. These fields are sent as system context and are not a secure store.

Avi adds a `# User` block to the system context when at least one field contains non-whitespace text. Values are trimmed, and empty, null, or whitespace-only fields are omitted individually. If all fields are empty, the entire block is omitted. For example:

```text
# User
- User name is John McAffee
- User profession is IT Developer
- User lives in United Kingdom
- User preferred language is English
```

Select **Save changes**. Unlike theme changes, personality, verbosity, and User details are not persisted immediately.

## Behavior and precedence

The selected personality, verbosity, and User details are stored as Tuning preferences. Personality is injected into ordinary conversations and Quick Chat windows. Verbosity and User details are injected into those and into headless Quick Chat calls. Unknown personalities fall back to None; missing or invalid verbosity values fall back to Medium.

Verbosity changes presentation detail, not reasoning effort or work quality. Low still requires material risks, uncertainty, failed validation, and blockers to be disclosed. High asks for more structure and supporting detail, but not repeated conclusions, routine tool narration, or generic background.

Personality and verbosity do not:

- override system or direct user instructions;
- grant tools or permissions;
- change Plan, Goal, or Ultra behavior;
- choose a model;
- change factual or validation requirements.

Project instructions remain applicable according to normal precedence. If you need a different tone or level of detail for only one task, ask for it directly in the message instead of changing the global settings.

See [Themes](Themes.md) and [Context management](Context%20management.md).
