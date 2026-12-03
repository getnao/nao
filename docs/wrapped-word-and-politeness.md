# nao Wrapped: top word and politeness meter

Two cards of the nao Wrapped event, computed from what each user typed to the agent in 2026:

- **Top word**: the word the user used the most in their prompts, filler words excluded.
- **Politeness meter**: how nice or mean the user was to the agent, as a score and as a rank among their colleagues.

Both are computed **without AI**: SQL fetches the prompts, then TypeScript counts words and matches a multilingual word list.

## Scope

- **In scope**: a backend function that returns both results for every user of an org. The admin-launched Wrapped job calls it and stores the results.
- **Out of scope**: the job itself, result storage, the admin trigger and the Wrapped page. Another piece of work owns these.
- **Databases**: PostgreSQL (nao Cloud) and SQLite (self-hosted), with one code path for both.
- **Window**: calendar year 2026 (UTC), across all projects of the org.
- **AI usage**: none. The admin's LLM tokens are not spent on these two cards.

## Languages

All languages are applied to every prompt, so no language detection is needed. This covers mixed-language users and the 1,179 users whose language is unknown.

| Rank | Language   | Users | Messages |
| ---- | ---------- | ----- | -------- |
| 1    | French     | 2,417 | 117,299  |
| 2    | English    | 1,987 | 86,767   |
| 3    | Spanish    | 835   | 60,313   |
| 4    | German     | 258   | 7,849    |
| 5    | Portuguese | 207   | 4,154    |
| 6    | Dutch      | 203   | 9,216    |
| 7    | Hebrew     | 185   | 14,511   |
| 8    | Danish     | 129   | 5,148    |
| 9    | Italian    | 71    | 2,306    |
| 9    | Russian    | 71    | 1,379    |
| 10   | Chinese    | 68    | 5,927    |
| –    | Unknown    | 1,179 | 21,071   |

Language-independent signals (emojis, shouting, repeated punctuation) are what make the meter work for the "Unknown" bucket.

## Data source

Prompts are rows of `message_part` with `type = 'text'`, joined to `chat_message` with `role = 'user'`, joined to `chat` and `project`.

| Filter                                                                                              | Why                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project.org_id = :orgId`                                                                           | All projects of the org.                                                                                                                                                        |
| `coalesce(chat_message.sender_user_id, chat.user_id) = :userId`                                     | The sender, same expression as `MESSAGE_SENDER_EXPR` in `usage.queries.ts`.                                                                                                     |
| `chat_message.source in ('web', 'slack', 'teams', 'telegram', 'mattermost', 'discord', 'whatsapp')` | Only prompts typed by a human. Excludes `automation`, `contextRecommendations`, `test`, `mcp` (written by another AI), `onboarding` (canned buttons), editors and `storyModel`. |
| `chat_message.superseded_at is null`                                                                | Skips old versions of edited messages.                                                                                                                                          |
| `chat.deleted_at is null`                                                                           | Skips deleted chats.                                                                                                                                                            |
| `chat_message.created_at >= 2026-01-01 and < 2027-01-01`                                            | Drizzle `gte`/`lt` with `Date` values, which work on both databases without a dialect branch.                                                                                   |

`source` exists since migration 0021, so every 2026 message has one.

Prototype on a local database: without the `source` filter, the top words were "file", "read" and "recommendation", which come from machine-written recommendation prompts. This filter matters more than any tokenization detail.

### Cleaning the text

Before counting, remove from each prompt:

- mention tokens `@[story:…]`, `@[story-folder:…]`, `@[schema:…]` and citation tokens `❝[n]` (formats in `apps/shared/src/mentions.ts`),
- hidden prompts starting with `[internal:` (onboarding),
- URLs, fenced code blocks and inline code, so pasted SQL does not make "select" everyone's top word.

## Top word

1. **Split into words** with `Intl.Segmenter` (`granularity: 'word'`, keep `isWordLike` segments). It is built into Bun and splits Chinese correctly, which a space or regex split cannot do: `请帮我分析一下上个月的收入谢谢` becomes `请|帮|我|分析|一下|上个|月|的|收入|谢谢`.
2. **Normalize**: lowercase, Unicode NFC, `’` to `'`.
3. **Remove French and Italian elisions**: `l'analyse` becomes `analyse`, `dell'anno` becomes `anno`.
4. **Drop**:
    - words without a letter (numbers, years),
    - words shorter than 3 characters, or shorter than 2 for Chinese characters, because most Chinese words are 2 characters,
    - stop words: the union of the [stopwords-iso](https://github.com/stopwords-iso/stopwords-iso) lists for the 11 languages (MIT, no dependencies, about 6,600 words).
5. **Count**, return the most frequent word and its count. On a tie, keep the first one reached. Return `null` when nothing is left.

Checked against the merged stop-word list: analytics words (`data`, `revenue`, `sales`, `client`, `table`, `month`, `week`) are kept, filler verbs (`show`, `give`) are dropped, and so are courtesy words (`merci`, `please`, `thanks`), which belong to the politeness card anyway.

### Known limits

- Hebrew attaches prefixes to words: `ותודה` ("and thanks") stays one word, so the same word can be counted under several forms.
- Words are not stemmed: `client` and `clients` count separately.

## Politeness meter

### Scoring a prompt

Each prompt gets a score, the sum of:

| Signal                                                            | Weight | Languages     |
| ----------------------------------------------------------------- | ------ | ------------- |
| Polite word or phrase (please, thanks, greeting, praise, apology) | +1     | Lexicon below |
| Frustration word or phrase (wrong, not working, I told you)       | −1     | Lexicon below |
| Insult or profanity                                               | −2     | Lexicon below |
| Positive emoji: 🙏 😊 🙂 ❤️ 👍 👏 🎉 😍 🥰                        | +1     | All           |
| Negative emoji: 😡 🤬 😤 🙄 💩 👎 🤦                              | −1     | All           |
| Shouting: at least 8 cased letters, all uppercase                 | −1     | Cased scripts |
| Repeated punctuation: `!!`, `??`, `?!`, `！！`, `？？`            | −1     | All           |

Each lexicon entry counts once per prompt, however many times it appears.

Hebrew and Chinese have no uppercase letters, so the shouting rule only counts cased letters (`\p{Lu}`, `\p{Ll}`) and skips these scripts by itself.

A prompt with a score above 0 is **nice**, below 0 is **mean**, otherwise **neutral**.

### Matching rules

Text is normalized for matching: lowercase, diacritics removed (`plaît` to `plait`, `scheiße` to `scheisse`, Hebrew vowel points removed), punctuation turned into spaces.

| Mode     | How it matches                                                             | Used for                                      |
| -------- | -------------------------------------------------------------------------- | --------------------------------------------- |
| `word`   | Equal to a whole word                                                      | Most entries                                  |
| `phrase` | Whole words in sequence, inside the normalized text                        | `thank you`, `por favor`, `vous plait`        |
| `stem`   | Start of a word                                                            | Inflected words: Russian, `fuck…`, `scheiss…` |
| Hebrew   | Like `word`, also with one leading prefix letter removed (`ו ה ב ל ש מ כ`) | Hebrew entries                                |
| Chinese  | Equal to an `Intl.Segmenter` word                                          | Chinese entries                               |

### Lexicon

Entries are written in their normalized form.

| Language   | Polite (+1)                                                                                                                                           | Frustration (−1)                                                                                               | Insult (−2)                                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| French     | merci, svp, stp, `vous plait`, `te plait`, bonjour, bonsoir, salut, coucou, parfait, genial, bravo, desole, pardon                                    | `c'est faux`, `marche pas`, `fonctionne pas`, `toujours pas`, `n'importe quoi`, `je t'ai dit`                  | nul, debile, merde, putain, connard, abruti, idiot, stupide, `ta gueule`                                       |
| English    | please, pls, plz, thanks, thx, `thank you`, cheers, appreciate, hello, hi, `good morning`, `great job`, `well done`, perfect, awesome, amazing, sorry | `that's wrong`, `still wrong`, `not working`, `doesn't work`, `i told you`, `not what i asked`, ugh, seriously | stupid, dumb, idiot, useless, moron, wtf, crap, `shut up`, stem `fuck`, stem `shit`                            |
| Spanish    | gracias, `por favor`, porfa, porfavor, hola, `buenos dias`, perfecto, genial, excelente, `buen trabajo`, perdon, disculpa                             | `otra vez`, `esta mal`, `no funciona`, `te dije`                                                               | mierda, joder, idiota, inutil, pendejo, carajo, puta, stem `estupid`                                           |
| German     | bitte, danke, `vielen dank`, hallo, `guten morgen`, `guten tag`, perfekt, toll, `gut gemacht`, entschuldigung                                         | `schon wieder`, `immer noch`, falsch, `funktioniert nicht`, `ich sagte`                                        | dumm, blod, idiot, nutzlos, verdammt, `halt die klappe`, stem `scheiss`                                        |
| Portuguese | obrigado, obrigada, valeu, `por favor`, ola, `bom dia`, perfeito, otimo, `muito bom`, desculpa                                                        | `de novo`, `esta errado`, `nao funciona`, `eu disse`, `ja falei`                                               | merda, porra, caralho, idiota, burro, inutil, stem `estupid`, stem `fod`                                       |
| Dutch      | alsjeblieft, alstublieft, `a u b`, bedankt, dankjewel, dankuwel, `dank je`, `dank u`, hallo, hoi, goedemorgen                                         | `nog steeds`, `werkt niet`, `klopt niet`, `ik zei`                                                             | klote, stom, nutteloos, idioot, lul, godverdomme, verdomme, stem `kut`                                         |
| Hebrew     | תודה, בבקשה, שלום, `בוקר טוב`, מעולה, מושלם, סליחה                                                                                                    | `לא עובד`, `לא נכון`, `אמרתי לך`                                                                               | דביל, אידיוט, חרא, זין, `חסר תועלת`, stem `מטומטמ`                                                             |
| Danish     | tak, `tusind tak`, `mange tak`, venligst, hej, `god morgen`, perfekt, undskyld                                                                        | forkert, `virker ikke`, `jeg sagde`                                                                            | lort, fandme, idiot, dum, ubrugelig, `for helvede`                                                             |
| Italian    | grazie, `per favore`, `per piacere`, ciao, buongiorno, perfetto, ottimo, bravo, scusa, scusami                                                        | sbagliato, `di nuovo`, `non funziona`, `ti ho detto`                                                           | cazzo, merda, idiota, inutile, `che schifo`, stem `stupid`, stem `vaffancul`                                   |
| Russian    | спасибо, пожалуйста, благодарю, привет, здравствуйте, отлично, молодец, stem `извин`                                                                  | неправильно, `не работает`, `я же сказал`                                                                      | идиот, дурак, тупой, тупая, херня, хрень, дерьмо, stem `бля`, stem `хуй`, stem `хуе`, stem `пизд`, stem `ебан` |
| Chinese    | 谢谢, 感谢, 多谢, 请, 您好, 你好, 辛苦了, 太棒了, 完美, 不好意思, 抱歉                                                                                | 不对, 错了, 又错了, 还是不对, 不行, 没用                                                                       | 傻逼, 笨蛋, 白痴, 他妈的, 废物, 滚                                                                             |

Words left out on purpose, because they mean something harmless in another language or in analytics:

| Word                             | Problem                                                 |
| -------------------------------- | ------------------------------------------------------- |
| `con`                            | French insult, Spanish and Italian "with".              |
| `pis`                            | Danish "piss", French `tant pis`.                       |
| `mist`                           | German "crap", English "mist".                          |
| `kanker`                         | Dutch curse, but also "cancer" in health data.          |
| `coño`                           | Becomes `cono` ("cone") once diacritics are removed.    |
| `垃圾`                           | "Garbage", but `垃圾数据` means junk data.              |
| `麻烦`                           | Polite "sorry to trouble you", but also "troublesome".  |
| `encore`, `again`, `שוב`, `igen` | Usually neutral ("show it again for March").            |
| `super`, `great`, `top`          | Often neutral (`super lent`, `greater than`, `top 10`). |

### Meter

For each user, with `ratio = (nice prompts − mean prompts) / prompts`:

- **Absolute score, from 0 to 100**: a neutral user starts at **60**, so people don't feel bad by default.
    - `ratio >= 0`: `60 + 40 × ratio`
    - `ratio < 0`: `60 + 60 × ratio`
- **Rank in the org**: "nicer than X% of your colleagues", the share of other users in the org with a lower absolute score. `null` when the user is alone or below the minimum number of prompts.

Returned breakdown: prompt count, nice, neutral and mean prompt counts, and the number of prompts with an insult, so the card can tell "frustrated" from "rude".

## Output shape

One entry per org member who sent at least one prompt in 2026:

```ts
{
	userId: string;
	topWord: { word: string; count: number } | null;
	politeness: {
		score: number;
		nicerThanPercent: number | null;
		prompts: number;
		nicePrompts: number;
		neutralPrompts: number;
		meanPrompts: number;
		insultPrompts: number;
	};
}
```

## Implementation plan

1. **`apps/backend/src/queries/wrapped.queries.ts`**: list the org members who sent a prompt in 2026, and fetch one user's prompt texts with the filters above.
2. **Scoring file in `apps/backend/src/utils/`**, with no database access: cleaning, `findTopWord(texts)`, `scorePoliteness(texts)`, the lexicon and the stop-word set.
3. **Service function** called by the Wrapped job: loops over the org one user at a time to keep memory low, then computes the ranks once every score is known.
4. **One test file** for the scoring utility, with `it.each` tables: one row per language for polite, frustration and insult, plus the excluded collisions, mention tokens, elisions, Chinese segmentation and Hebrew prefixes.

## Open questions

- **Stop words**: add `stopwords-iso` as a dependency, or copy the 11 lists into the repo as one JSON file?
- **Lexicon review**: the Hebrew, Russian, Chinese, Danish and Dutch entries need a check by a native speaker before launch.
- **Minimum prompts**: how many prompts does a user need to get a rank? 10 is proposed, so 3 polite prompts don't make someone the nicest person in the company.
- **Feedback votes**: should thumbs up and down (`message_feedback.vote`) count toward the meter? They are language-independent.
- **Frustration weight**: should frustration lower the meter, or only feed a separate "frustrated" label on the card?
- **Display form of the top word**: lowercase, or the user's most common capitalization (`ARR` rather than `arr`)?
- **Validation**: before launch, run the scoring on a sample of real 2026 prompts per language and read the top nice and mean prompts to catch false positives.
