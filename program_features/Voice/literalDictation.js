/**
 * Literal dictation: turns spoken code into typed code for Student mode.
 *
 * This is deliberately rule-based, with no AI call. Every word it writes is a word the
 * student said, so "write a bubble sort" cannot come back as a bubble sort no matter how
 * it is phrased. It only adds the punctuation that speech leaves out, such as the
 * parentheses in "range 10".
 *
 * No VS Code dependency: everything here is a pure function of the transcript.
 */

const STUDENT_MODE_REFUSAL =
  "You're in Student mode, so I can't write that code for you, but you can do this. " +
  "Please tell me the exact code you want on the line. " +
  "For example, say: for i in range 10.";

const LOOSE_DICTATION_REFUSAL =
  "You're in Student mode, so I can't write that code for you, but you can do this. " +
  "Please describe one line at a time. " +
  "For example, say: loop i from 0 to 9.";

class NotLiteralCode extends Error {}

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const PYTHON_KEYWORDS = new Set(
  ("for while if elif else def class return in not and or is import from as try except " +
    "finally with break continue pass lambda yield raise global nonlocal assert del " +
    "async await true false none").split(" "),
);

const C_FAMILY_KEYWORDS = new Set(
  ("for while do if else switch case default return break continue int float double char " +
    "void bool boolean const let var function class struct public private protected static " +
    "new null true false include using namespace import export from try catch finally " +
    "throw typeof instanceof extends implements interface enum").split(" "),
);

const PYTHON_SPELLING = { true: "True", false: "False", none: "None" };

const PYTHON_EXCEPTIONS = {
  value_error: "ValueError",
  type_error: "TypeError",
  index_error: "IndexError",
  key_error: "KeyError",
  name_error: "NameError",
  attribute_error: "AttributeError",
  runtime_error: "RuntimeError",
  zero_division_error: "ZeroDivisionError",
  file_not_found_error: "FileNotFoundError",
};

// How much of what follows belongs inside the parentheses:
//   atom   - one value:             "len arr minus 1"  -> len(arr) - 1
//   atoms  - values split by commas: "zip a comma b"   -> zip(a, b)
//   greedy - the whole expression:  "range n minus 1"  -> range(n - 1)
const PYTHON_CALLS = {
  range: "greedy",
  print: "greedy",
  enumerate: "atom",
  len: "atom",
  int: "atom",
  str: "atom",
  float: "atom",
  bool: "atom",
  list: "atom",
  tuple: "atom",
  sorted: "atom",
  reversed: "atom",
  sum: "atom",
  abs: "atom",
  ord: "atom",
  chr: "atom",
  type: "atom",
  input: "atom",
  zip: "atoms",
  isinstance: "atoms",
  // Also everyday variable names ("min index"), so these need a comma to be a call.
  min: "list",
  max: "list",
};

const PYTHON_METHODS = new Set(
  ("append extend insert remove pop index count join split replace get add update " +
    "format startswith endswith").split(" "),
);

// Longest phrases first; see matchPhrase.
const PHRASES = {
  "is greater than or equal to": ">=",
  "greater than or equal to": ">=",
  "greater than or equals": ">=",
  "greater than equals": ">=",
  "is less than or equal to": "<=",
  "less than or equal to": "<=",
  "less than or equals": "<=",
  "less than equals": "<=",
  "is not equal to": "!=",
  "does not equal": "!=",
  "not equal to": "!=",
  "not equals": "!=",
  "is equal to": "==",
  "equals equals": "==",
  "equal equal": "==",
  "double equals": "==",
  "equal to": "==",
  "is greater than": ">",
  "greater than": ">",
  "is less than": "<",
  "less than": "<",
  "plus equals": "+=",
  "minus equals": "-=",
  "times equals": "*=",
  "divided by equals": "/=",
  "equals to": "=",
  equals: "=",
  equal: "=",
  plus: "+",
  minus: "-",
  negative: "-",
  times: "*",
  star: "*",
  "double star": "**",
  "to the power of": "**",
  "floor divided by": "//",
  "double slash": "//",
  "divided by": "/",
  slash: "/",
  modulo: "%",
  mod: "%",
  percent: "%",
  arrow: "->",
  "fat arrow": "=>",
  "at sign": "@",
  colon: ":",
  cologne: ":",
  semicolon: ";",
  "semi colon": ";",
  comma: ",",
  dot: ".",
  period: ".",
  "empty paren": "()",
  "empty parens": "()",
  "empty parentheses": "()",
  "open close paren": "()",
  "open close parens": "()",
};

// Speech-to-text hears "paren" in many ways.
for (const word of ["paren", "parens", "parent", "parenthesis", "parentheses"]) {
  for (const open of ["open", "left"]) PHRASES[`${open} ${word}`] = "(";
  for (const close of ["close", "closed", "right"])
    PHRASES[`${close} ${word}`] = ")";
}
for (const word of ["bracket", "square bracket"]) {
  for (const open of ["open", "left"]) PHRASES[`${open} ${word}`] = "[";
  for (const close of ["close", "closed", "right"])
    PHRASES[`${close} ${word}`] = "]";
}
for (const word of ["brace", "curly", "curly brace", "curly bracket"]) {
  for (const open of ["open", "left"]) PHRASES[`${open} ${word}`] = "{";
  for (const close of ["close", "closed", "right"])
    PHRASES[`${close} ${word}`] = "}";
}

const C_FAMILY_PHRASES = {
  "plus plus": "++",
  "minus minus": "--",
  "double colon": "::",
  and: "&&",
  or: "||",
  not: "!",
};

const MAX_PHRASE_WORDS = 6;

const ONES = (
  "zero one two three four five six seven eight nine ten eleven twelve thirteen " +
  "fourteen fifteen sixteen seventeen eighteen nineteen"
).split(" ");
const TENS = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const ASSIGNMENTS = new Set(["=", "+=", "-=", "*=", "/="]);
const COMPARISONS = new Set(["==", "!=", "<", ">", "<=", ">="]);
const OPENERS = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

// ---------------------------------------------------------------------------
// Spotting requests ("write a loop") as opposed to code ("for i in range 10")
// ---------------------------------------------------------------------------

const REQUEST_OPENING =
  /^(please|can|could|would|will you|i want|i need|i would|i'd|let's|lets|help|how|what|why|show me|give me|tell me|you)\b/;

const DESCRIPTION = /\b(for|while|do while) loop\b(?! in\b)|\b(if|if else) statement\b/;

const REQUEST_VERBS = new Set(
  ("write create make generate implement build code solve fix finish complete do add insert " +
    "put sort use loop iterate set start calculate compute find check declare initialize " +
    "swap compare stop exit skip repeat reverse remove increment decrement increase decrease " +
    "append subtract").split(" "),
);

// Words that belong in a sentence about code, not in a line of code.
const SENTENCE_WORDS = new Set(
  ("the an that which please would could should to so me it still").split(" "),
);

const MAX_NAME_WORDS = 4;

function isRequest(text) {
  return REQUEST_OPENING.test(text) || DESCRIPTION.test(text);
}

// ---------------------------------------------------------------------------
// Transcript -> tokens
// ---------------------------------------------------------------------------

function isPythonLike(languageId) {
  return String(languageId || "python").toLowerCase() === "python";
}

/** Pulls quoted text out first, so its words and capitals are left exactly as spoken. */
function extractStrings(text) {
  const strings = [];
  const keep = (isFormatted, body) => {
    let content = body.trim().replace(/,$/, "");
    if (isFormatted) {
      content = content
        .replace(/\s*\bopen (?:curly )?brace\b\s*/gi, " {")
        .replace(/\s*\bclosed? (?:curly )?brace\b/gi, "}");
    }
    const escaped = content.trim().replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    strings.push(`${isFormatted ? "f" : ""}"${escaped}"`);
    return ` \u0001${strings.length - 1}\u0001 `;
  };

  const withoutTypedQuotes = text
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/(\bf\s*)?"([^"]*)"/gi, (_m, f, body) => keep(Boolean(f), body));

  const remaining = withoutTypedQuotes.replace(
    /\b(f(?:[ -]?string)?[ ,]+)?(?:open |begin |start )?quotes?\b[,:]?\s*(.*?)\s*\b(?:(?:close|closed|end) quotes?|unquote|quotes?)\b/gi,
    (_m, f, body) => keep(Boolean(f), body),
  );

  return { text: remaining, strings };
}

function readNumberWord(words, index) {
  const word = words[index];
  if (word in TENS) {
    const ones = ONES.indexOf(words[index + 1]);
    if (ones >= 1 && ones <= 9) return { value: TENS[word] + ones, used: 2 };
    return { value: TENS[word], used: 1 };
  }

  const value = ONES.indexOf(word);
  if (value < 0) return null;
  if (words[index + 1] === "hundred") return { value: value * 100, used: 2 };
  return { value, used: 1 };
}

function tokenize(line, strings, python) {
  const phrases = python ? PHRASES : { ...PHRASES, ...C_FAMILY_PHRASES };
  const keywords = python ? PYTHON_KEYWORDS : C_FAMILY_KEYWORDS;

  const raw =
    line
      .toLowerCase()
      .replace(/[.?!]+\s*$/, "")
      .replace(/[.?!]+\s+/g, " ")
      .replace(/'/g, "")
      .match(
        /\u0001\d+\u0001|\d+(?:\.\d+)?|[a-z_]\w*|\*\*|\/\/|[=!<>+\-*/]=|->|=>|&&|\|\||\+\+|--|::|[^\s\w]/g,
      ) || [];

  // Common mishearings, only where no other reading makes sense.
  if (python) {
    if (["4", "four", "fore"].includes(raw[0]) && raw.includes("in")) {
      raw[0] = "for";
    }
    if (["deaf", "death", "define", "function"].includes(raw[0])) raw[0] = "def";
    if (raw[0] === "def" && raw[1] === "function") raw.splice(1, 1);
    if (raw[0] === "elf") raw[0] = "elif";
    if (["else", "l"].includes(raw[0]) && raw[1] === "if") {
      raw.splice(0, 2, "elif");
    }
  }

  const tokens = [];
  for (let i = 0; i < raw.length; ) {
    const word = raw[i];

    if (word[0] === "\u0001") {
      tokens.push({ kind: "str", text: strings[Number(word.slice(1, -1))] });
      i += 1;
      continue;
    }

    let matched = 0;
    for (let size = MAX_PHRASE_WORDS; size > 0 && !matched; size--) {
      const phrase = raw.slice(i, i + size).join(" ");
      if (!Object.prototype.hasOwnProperty.call(phrases, phrase)) continue;
      const symbol = phrases[phrase];
      if (symbol === "()") {
        tokens.push({ kind: "op", text: "(" }, { kind: "op", text: ")" });
      } else {
        tokens.push({ kind: "op", text: symbol });
      }
      matched = Math.min(size, raw.length - i);
    }
    if (matched) {
      i += matched;
      continue;
    }

    const number = /^\d/.test(word)
      ? { value: word, used: 1 }
      : readNumberWord(raw, i);
    if (number) {
      i += number.used;
      let text = String(number.value);
      if (raw[i] === "point") {
        const decimals = /^\d+$/.test(raw[i + 1] || "")
          ? { value: raw[i + 1], used: 1 }
          : readNumberWord(raw, i + 1);
        if (decimals) {
          text += `.${decimals.value}`;
          i += 1 + decimals.used;
        }
      }
      tokens.push({ kind: "num", text });
      continue;
    }

    if (/^[a-z_]/.test(word)) {
      tokens.push({ kind: keywords.has(word) ? "kw" : "word", text: word });
    } else {
      // A comma in a transcript is usually just a pause; see dropPauseCommas.
      tokens.push({ kind: "op", text: word, typed: true });
    }
    i += 1;
  }

  return dropPauseCommas(tokens);
}

/** Keeps a typed comma only where code could have one: between two values. */
function dropPauseCommas(tokens) {
  const endsValue = (t) =>
    t && (["num", "str", "word"].includes(t.kind) || CLOSERS.has(t.text));
  const startsValue = (t) =>
    t &&
    (["num", "str", "word"].includes(t.kind) ||
      t.text in OPENERS ||
      t.text === "-");

  return tokens.filter(
    (token, i) =>
      !(token.typed && token.text === ",") ||
      (endsValue(tokens[i - 1]) && startsValue(tokens[i + 1])),
  );
}

// ---------------------------------------------------------------------------
// Tokens -> code
// ---------------------------------------------------------------------------

const pascal = (words) =>
  words.map((w) => w[0].toUpperCase() + w.slice(1)).join("");

function buildLine(tokens, languageId) {
  const python = isPythonLike(languageId);
  const camelCase = /^(javascript|typescript|java|csharp|c#)/i.test(
    String(languageId || ""),
  );
  const ofIsKeyword =
    /^(javascript|typescript)/i.test(String(languageId || "")) &&
    tokens[0]?.text === "for";
  let pos = 0;

  const op = (text) => ({ kind: "op", text });
  const isOp = (token, text) => token?.kind === "op" && token.text === text;
  const isWord = (token, text) => token?.kind === "word" && token.text === text;
  const startsValue = (token) =>
    Boolean(token) &&
    (["num", "str"].includes(token.kind) ||
      (token.kind === "word" && !["sub", "of"].includes(token.text)) ||
      (token.kind === "kw" && ["true", "false", "none"].includes(token.text)) ||
      isOp(token, "-") ||
      isOp(token, "["));

  /** Joins neighbouring words into one name: "total score" -> total_score. */
  function readName(previous) {
    const words = [];
    let style = previous?.text === "class" ? "pascal" : null;
    let spelledOut = false;
    let dunder = false;

    while (tokens[pos]?.kind === "word") {
      const word = tokens[pos].text;
      const next = tokens[pos + 1];
      if (words.length && (word === "sub" || (word === "of" && !ofIsKeyword))) {
        break;
      }
      if (!words.length && next?.kind === "word") {
        if (word === "capital" || word === "cap") {
          style = "pascal";
          pos += 1;
          continue;
        }
        if (word === "dunder") {
          dunder = true;
          pos += 1;
          continue;
        }
        if (word === "all" && ["caps", "cap"].includes(next.text)) {
          style = "upper";
          pos += 2;
          continue;
        }
      }
      if (word === "underscore") {
        spelledOut = true;
      } else {
        words.push(word);
      }
      pos += 1;
    }

    if (!words.length) throw new NotLiteralCode("no name");
    if (!spelledOut) {
      const sentence =
        words.some((w) => SENTENCE_WORDS.has(w)) ||
        (words.length > 1 && words.includes("a")) ||
        words.length > MAX_NAME_WORDS;
      if (sentence) throw new NotLiteralCode("reads as a sentence");
    }

    // "num 1" is the name num1
    let suffix = "";
    if (tokens[pos]?.kind === "num" && /^\d+$/.test(tokens[pos].text)) {
      suffix = tokens[pos].text;
      pos += 1;
    }

    let text = words.join("_");
    if (style === "pascal") text = pascal(words);
    else if (style === "upper") text = text.toUpperCase();
    else if (python && PYTHON_EXCEPTIONS[text]) text = PYTHON_EXCEPTIONS[text];
    else if (camelCase && !spelledOut) {
      text = words[0] + pascal(words.slice(1));
    }
    if (dunder) text = `__${text}__`;

    return {
      kind: "name",
      text: text + suffix,
      looseWords: spelledOut || style || dunder ? 1 : words.length,
    };
  }

  /** True when the words at `pos` are being assigned to, so "sum total equals" is a name. */
  function isAssignedTo(start) {
    if (start !== 0) return false;
    let i = start;
    while (tokens[i]?.kind === "word" || tokens[i]?.kind === "num") i++;
    return tokens[i]?.kind === "op" && ASSIGNMENTS.has(tokens[i].text);
  }

  function callStyleAt(index) {
    const token = tokens[index];
    if (!python || token?.kind !== "word") return null;
    if (isWord(tokens[index + 1], "underscore")) return null;
    // "enum" is the natural short way to say enumerate
    const name = token.text === "enum" ? "enumerate" : token.text;
    const style = Object.prototype.hasOwnProperty.call(PYTHON_CALLS, name)
      ? PYTHON_CALLS[name]
      : null;
    if (!style || !startsValue(tokens[index + 1]) || isAssignedTo(index)) {
      return null;
    }
    if (style === "list") {
      // "a sub min index comma" is an index called min_index, not min(index, ...)
      if (isWord(tokens[index - 1], "sub")) return null;
      let i = index + 1;
      while (["word", "num"].includes(tokens[i]?.kind)) i++;
      return isOp(tokens[i], ",") ? { name, style: "atoms" } : null;
    }
    return { name, style };
  }

  function readArguments(style, { stopAtComparison = true } = {}) {
    if (style === "atom") return readValue();
    if (style === "atoms") {
      const out = readValue();
      while (isOp(tokens[pos], ",") && startsValue(tokens[pos + 1])) {
        out.push(tokens[pos++]);
        out.push(...readValue());
      }
      return out;
    }
    return readUntil((token) => {
      if (token.kind === "kw") {
        return !["true", "false", "none", "not"].includes(token.text);
      }
      if (token.kind !== "op") return false;
      return (
        token.text === ":" ||
        token.text === ";" ||
        CLOSERS.has(token.text) ||
        (stopAtComparison && COMPARISONS.has(token.text))
      );
    });
  }

  /** One value plus whatever hangs off it: arr, arr[j], arr.append(5), f(x). */
  function readValue(previous) {
    const out = [];
    if (isOp(tokens[pos], "-")) out.push(tokens[pos++]);

    const token = tokens[pos];
    if (!token) return out;

    const call = callStyleAt(pos);
    if (call) {
      pos += 1;
      out.push({ kind: "name", text: call.name }, op("("));
      out.push(
        ...readArguments(call.style, {
          stopAtComparison: call.name !== "print",
        }),
        op(")"),
      );
    } else if (token.kind === "word") {
      out.push(readName(previous));
    } else if (token.text in OPENERS) {
      out.push(...readGroup());
    } else {
      pos += 1;
      out.push(
        token.kind === "kw" && python && PYTHON_SPELLING[token.text]
          ? { kind: "name", text: PYTHON_SPELLING[token.text] }
          : token,
      );
    }

    for (;;) {
      const next = tokens[pos];
      if (isOp(next, ".") && tokens[pos + 1]?.kind === "word") {
        out.push(tokens[pos++]);
        if (
          python &&
          PYTHON_METHODS.has(tokens[pos].text) &&
          startsValue(tokens[pos + 1])
        ) {
          out.push({ kind: "name", text: tokens[pos++].text }, op("("));
          out.push(...readArguments("greedy"), op(")"));
        } else {
          out.push(readName());
        }
      } else if (isOp(next, "(") || isOp(next, "[")) {
        out.push(...readGroup());
      } else if (isWord(next, "sub") && startsValue(tokens[pos + 1])) {
        pos += 1;
        out.push(op("["), ...readValue(), op("]"));
      } else if (isWord(next, "of") && !ofIsKeyword) {
        pos += 1;
        out.push(op("("), ...readArguments("greedy"), op(")"));
      } else {
        return out;
      }
    }
  }

  function readGroup() {
    const open = tokens[pos++];
    const close = OPENERS[open.text];
    const inner = readUntil((token) => isOp(token, close));
    const out = [open, ...inner];
    if (isOp(tokens[pos], close)) out.push(tokens[pos++]);
    return out;
  }

  function readUntil(stop) {
    const out = [];
    while (pos < tokens.length && !stop(tokens[pos])) {
      const token = tokens[pos];
      if (
        token.kind === "op" ? token.text in OPENERS : token.kind !== "kw"
      ) {
        out.push(...readValue(out[out.length - 1]));
      } else {
        pos += 1;
        out.push(
          token.kind === "kw" && python && PYTHON_SPELLING[token.text]
            ? { kind: "name", text: PYTHON_SPELLING[token.text] }
            : token,
        );
      }
    }
    return out;
  }

  const output = readUntil(() => false);

  // Several ordinary words and nothing else ("bubble sort") is a topic, not code.
  if (output.length === 1 && output[0].looseWords > 1) {
    throw new NotLiteralCode("only a phrase");
  }

  return formatTokens(output, python);
}

/** Lays tokens out with conventional spacing. */
function formatTokens(tokens, python) {
  let code = "";
  const brackets = [];
  let previous = null;
  let glueNext = true;

  for (const token of tokens) {
    const { kind, text } = token;
    const afterValue =
      previous &&
      (["name", "num", "str"].includes(previous.kind) ||
        CLOSERS.has(previous.text));
    const inside = brackets[brackets.length - 1];
    let spaceBefore = !glueNext;
    let glueAfter = false;

    if (kind === "op") {
      if (text in OPENERS) {
        if (afterValue && text !== "{") spaceBefore = false;
        brackets.push(text);
        glueAfter = true;
      } else if (CLOSERS.has(text)) {
        brackets.pop();
        spaceBefore = false;
      } else if (text === "." || text === "::") {
        spaceBefore = false;
        glueAfter = true;
      } else if ([",", ":", ";"].includes(text)) {
        spaceBefore = false;
        glueAfter = text === ":" && inside === "[";
      } else if (["++", "--"].includes(text)) {
        if (afterValue) spaceBefore = false;
        else glueAfter = true;
      } else if (text === "=" && python && inside === "(") {
        spaceBefore = false;
        glueAfter = true;
      } else if (["!", "@"].includes(text)) {
        glueAfter = true;
      } else if (["-", "*", "**"].includes(text) && !afterValue) {
        glueAfter = true;
      }
    }

    code += (spaceBefore && code ? " " : "") + text;
    glueNext = glueAfter;
    previous = token;
  }

  return code;
}

// ---------------------------------------------------------------------------
// Loose dictation (Python): one plain-language statement -> one line of code
// ---------------------------------------------------------------------------

const NUMBER = `(?:\\d+|${ONES.slice(1, 11).join("|")})`;

// Each rule rewrites a described statement into the strict wording for the same line.
// A rule may only cover a single statement. Anything that would take several lines, or
// needs a decision the student has not made, has no rule and is declined.
const LOOSE_RULES = [
  [/^(?:set|initialize|start) (.+?) (?:to|equal to|as|at) (.+)$/, "$1 equals $2"],
  [/^let (.+?) (?:be|equal|equals) (.+)$/, "$1 equals $2"],
  [
    /^(?:for each|for every|loop (?:over|through) (?:each|every)) (.+?) in (.+)$/,
    "for $1 in $2",
  ],
  [/^(?:loop|repeat) while (.+)$/, "while $1"],
  [/^swap (.+?) (?:and|with) (.+)$/, "$1 comma $2 equals $2 comma $1"],
  [/^(?:increment|increase) (.+?) by (.+)$/, "$1 plus equals $2"],
  [/^(?:decrement|decrease) (.+?) by (.+)$/, "$1 minus equals $2"],
  [/^(?:increment|increase) (.+)$/, "$1 plus equals 1"],
  [/^(?:decrement|decrease) (.+)$/, "$1 minus equals 1"],
  [/^append (.+?) to (.+)$/, "$2 dot append $1"],
  [/^add (.+?) to (.+)$/, "$2 plus equals $1"],
  [/^subtract (.+?) from (.+)$/, "$2 minus equals $1"],
  [/^(?:check if|check whether) (.+)$/, "if $1"],
  [/^otherwise if (.+)$/, "elif $1"],
  [/^otherwise$/, "else"],
  [/^(?:stop|exit|end|leave|break out of) (?:\w )?loop$/, "break"],
];

/** "parameters a and b" -> "a comma b" */
const spokenList = (text) =>
  (text || "").replace(/\s*(?:,\s*(?:and\s+)?|\band\b)\s*/g, " comma ").trim();

/** Rewrites a described statement as strict dictation, or returns it unchanged. */
function rewriteLoose(spoken) {
  let text = spoken
    .toLowerCase()
    .replace(/[.?!]+\s*$/, "")
    .replace(/^(?:please|then)[, ]+|^(?:now|next|first|finally),\s*/, "")
    .replace(/^(?:inside|in|after|before) (?:that|the|both|this)\b[^,]*,\s*(?:then )?/, "")
    .replace(/\b(?:the|an)\s+/g, "")
    .replace(/,?\s*\b(?:including|inclusive)\b.*$/, "")
    .replace(/\blength of\b/g, "len")
    .replace(/\s*(?:\bcolon\b|:)\s*$/, "")
    .trim();

  // "a sub j plus 1" nearly always means the next item, a[j + 1]
  text = text.replace(
    new RegExp(`\\bsub (\\w+) ?(plus|minus|\\+|-) ?(${NUMBER})\\b`, "g"),
    "open bracket $1 $2 $3 close bracket",
  );

  // Counting loops. Spoken ranges include their last value; Python's do not.
  const loop = text.match(
    /^(?:loop|iterate|for)(?: loop)? (?:with |over )?(.+?) (?:goes |going )?from (.+?) (?:up )?to (.+)$/,
  );
  if (loop && !/\bloop\b/.test(loop[1])) {
    return {
      text: `for ${loop[1]} in range ${loop[2]} comma ${loop[3]} plus 1`,
      countingLoop: true,
    };
  }

  const definition = text.match(
    new RegExp(
      "^(?:(?:define|create|make|write|declare) )?(?:a |new )*function (?:named |called )(.+?)" +
        `(?: (?:with|that takes|taking) (?:(?:a|no|${NUMBER}) )?(?:parameters?|arguments?)?[, ]*(.*))?$`,
    ),
  );
  if (definition) {
    return {
      text: `def ${definition[1]} open paren ${spokenList(definition[2])} close paren`,
    };
  }

  const call = text.match(/^call (.+?)(?: with (.+))?$/);
  if (call) return { text: `${call[1]} of ${spokenList(call[2])}` };

  for (const [pattern, replacement] of LOOSE_RULES) {
    if (pattern.test(text)) {
      text = text.replace(pattern, replacement);
      break;
    }
  }

  return { text: text.replace(/^((?:if|elif) .+) then$/, "$1") };
}

/** Finds `target` outside brackets and quotes; -1 if absent. */
function findAtTopLevel(code, target) {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '"' && code[i - 1] !== "\\") quoted = !quoted;
    if (quoted) continue;
    if (code[i] in OPENERS) depth++;
    else if (CLOSERS.has(code[i])) depth--;
    else if (depth === 0 && code.startsWith(target, i)) return i;
  }
  return -1;
}

/** Fills in what loose dictation lets a student leave out: colons, and == in tests. */
function finishLoose(code, countingLoop) {
  let line = code;

  if (countingLoop) {
    line = line
      .replace(/ - (\d+) \+ 1\)$/, (_m, n) => (n === "1" ? ")" : ` - ${n - 1})`))
      .replace(/([(,] ?)(\d+) \+ 1\)$/, (_m, before, n) => `${before}${Number(n) + 1})`)
      .replace(/range\(0, /, "range(");
  }

  const header = line.match(
    /^(for|while|if|elif|else|def|class|try|except|finally|with)\b/,
  )?.[1];
  if (!header) return line;

  if (["if", "elif", "while"].includes(header)) {
    for (let at; (at = findAtTopLevel(line, " = ")) >= 0; ) {
      line = `${line.slice(0, at)} == ${line.slice(at + 3)}`;
    }
    line = line.replace(/ is (?=[\d"-])/g, " == ");
  }
  if (header === "def" && !line.includes("(")) line += "()";
  return findAtTopLevel(line, ":") >= 0 ? line : `${line}:`;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Converts a spoken line of code to text.
 *
 * @param {string} transcript what the student said
 * @param {string} languageId VS Code language id; Python gets the fullest support
 * @param {string} indentation prefix for any line after the first
 * @param {{loose?: boolean}} options loose also accepts one statement described in plain
 *   words ("set total to 0") and adds colons. Python only; other languages stay strict.
 * @returns {{ok: true, code: string} | {ok: false, reason: string}} ok is false when the
 *   student asked for code instead of saying it
 */
function dictateLiteralCode(
  transcript,
  languageId = "python",
  indentation = "",
  { loose = false } = {},
) {
  const python = isPythonLike(languageId);
  const describing = loose && python;
  const extracted = extractStrings(String(transcript || ""));
  const spokenLines = extracted.text.split(/[,.]?\s*\b(?:new ?line|next line)\b[,.]?/i);

  try {
    const lines = spokenLines.map((spoken) => {
      let text = spoken.trim();
      let indent = "";
      for (let m; (m = text.match(/^(?:indent|tab)\b[,.]?\s*/i)); ) {
        indent += "    ";
        text = text.slice(m[0].length);
      }
      if (!text) return indent;

      const comment = text.match(/^(?:comment|hash sign|hashtag|#)[,:]?\s+(.*)$/i);
      if (comment) {
        const body = comment[1].replace(
          /\s*\u0001(\d+)\u0001\s*/g,
          (_m, i) => ` ${extracted.strings[Number(i)]} `,
        );
        return `${indent}${python ? "#" : "//"} ${body.trim()}`;
      }

      let countingLoop = false;
      if (describing) {
        const rewritten = rewriteLoose(text);
        text = rewritten.text;
        countingLoop = Boolean(rewritten.countingLoop);
      }

      if (isRequest(text.toLowerCase())) {
        throw new NotLiteralCode("asks for code");
      }

      const tokens = tokenize(text, extracted.strings, python);
      if (!tokens.length) return indent;

      const [first, second] = tokens;
      if (
        REQUEST_VERBS.has(first.text) &&
        second &&
        second.kind !== "op" &&
        !["of", "sub", "underscore"].includes(second.text) &&
        !(first.kind === "kw" && second.kind === "op")
      ) {
        throw new NotLiteralCode("asks for code");
      }

      const line = buildLine(tokens, languageId);
      return indent + (describing ? finishLoose(line, countingLoop) : line);
    });

    const code = lines.join(`\n${indentation}`);
    if (!code.trim()) return { ok: false, reason: "nothing to write" };
    return { ok: true, code };
  } catch (error) {
    if (error instanceof NotLiteralCode) {
      return { ok: false, reason: error.message };
    }
    throw error;
  }
}

const SPOKEN_SYMBOLS = {
  "==": "equals equals",
  "!=": "not equal to",
  ">=": "greater than or equal to",
  "<=": "less than or equal to",
  "+=": "plus equals",
  "-=": "minus equals",
  "*=": "times equals",
  "/=": "divided by equals",
  "**": "double star",
  "//": "double slash",
  "->": "arrow",
  "=>": "fat arrow",
  "&&": "and and",
  "||": "or or",
  "++": "plus plus",
  "--": "minus minus",
  "(": "open paren",
  ")": "close paren",
  "[": "open bracket",
  "]": "close bracket",
  "{": "open brace",
  "}": "close brace",
  ":": "colon",
  ";": "semicolon",
  ",": "comma",
  ".": "dot",
  "=": "equals",
  ">": "greater than",
  "<": "less than",
  "+": "plus",
  "-": "minus",
  "*": "star",
  "/": "slash",
  "%": "percent",
  '"': "quote",
  "\n": "new line",
};

/** Spells out punctuation, which speech engines otherwise skip. */
function describeCodeForSpeech(code) {
  return code
    .replace(/\n\s*/g, "\n")
    .replace(
      /(\d)\.(\d)|[=!<>+\-*/]=|\*\*|\/\/|->|=>|&&|\|\||\+\+|--|[()[\]{}:;,.=<>+\-*/%"\n]/g,
      (symbol, whole, decimal) =>
        whole !== undefined
          ? `${whole}.${decimal}`
          : ` ${SPOKEN_SYMBOLS[symbol]} `,
    )
    .replace(/\s+/g, " ")
    .trim();
}

module.exports = {
  STUDENT_MODE_REFUSAL,
  LOOSE_DICTATION_REFUSAL,
  dictateLiteralCode,
  describeCodeForSpeech,
};
