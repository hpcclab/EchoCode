import "./helpers/vscodeMock.js";
import { strict as assert } from "assert";
import { suite, test, setup, teardown } from "mocha";
import * as path from "path";
import { createRequire } from "module";

// See voiceCommandRouter.test.ts for why this is seeded from a plain path
const nodeRequire = createRequire(path.join(process.cwd(), "package.json"));
const resolve = (file: string) =>
  nodeRequire.resolve(path.join(process.cwd(), file));

const AI_REQUEST = "Core/program_settings/program_settings/AIrequest.js";
const SPEECH = "Core/program_settings/speech_settings/speechHandler.js";

/**
 * These run the real feature modules with only speech, the AI backend, and the mode
 * faked, and call the registered commands directly. That is what the Command Palette,
 * voice commands, and other extensions do, and keybinding conditions do not apply there.
 */
suite("EchoCode – Student Mode Locks", () => {
  const vscodeGlobal: any = (globalThis as any).vscode;
  const commands = new Map<string, (...args: any[]) => any>();
  let mode: string;
  let spoken: string[];
  let aiRequests: any[];
  let aiReply: string;
  let saved: Record<string, any>;
  let cacheBefore: Set<string>;

  function load(file: string) {
    return nodeRequire(resolve(file));
  }

  function stub(file: string, exports: any) {
    (nodeRequire.cache as any)[resolve(file)] = {
      id: resolve(file),
      filename: resolve(file),
      loaded: true,
      exports,
    };
  }

  setup(() => {
    mode = "student";
    spoken = [];
    aiRequests = [];
    aiReply = "";
    commands.clear();

    // Start from, and leave behind, a clean module cache for the extension's own code
    for (const key of Object.keys(nodeRequire.cache)) {
      if (!key.includes("node_modules") && !key.includes(`${path.sep}test${path.sep}`)) {
        delete nodeRequire.cache[key];
      }
    }
    cacheBefore = new Set(Object.keys(nodeRequire.cache));

    saved = {
      registerCommand: vscodeGlobal.commands.registerCommand,
      registerTextEditorCommand: vscodeGlobal.commands.registerTextEditorCommand,
      getConfiguration: vscodeGlobal.workspace.getConfiguration,
      showWarningMessage: vscodeGlobal.window.showWarningMessage,
      showInformationMessage: vscodeGlobal.window.showInformationMessage,
      registerWebviewViewProvider:
        vscodeGlobal.window.registerWebviewViewProvider,
      CancellationTokenSource: vscodeGlobal.CancellationTokenSource,
      activeTextEditor: vscodeGlobal.window.activeTextEditor,
    };
    vscodeGlobal.window.activeTextEditor = undefined;
    const register = (id: string, handler: any) => {
      commands.set(id, handler);
      return { dispose: () => {} };
    };
    vscodeGlobal.commands.registerCommand = register;
    vscodeGlobal.commands.registerTextEditorCommand = register;
    vscodeGlobal.window.showWarningMessage = async () => undefined;
    vscodeGlobal.window.showInformationMessage = async () => undefined;
    vscodeGlobal.window.registerWebviewViewProvider = () => ({
      dispose: () => {},
    });
    vscodeGlobal.CancellationTokenSource = class {
      token = {};
    };
    vscodeGlobal.workspace.getConfiguration = () => ({
      get: (key: string, fallback: unknown) =>
        key === "mode" ? mode : fallback,
    });

    stub(SPEECH, {
      speakMessage: async (message: string) => {
        spoken.push(message);
      },
    });
  });

  teardown(() => {
    vscodeGlobal.commands.registerCommand = saved.registerCommand;
    vscodeGlobal.commands.registerTextEditorCommand =
      saved.registerTextEditorCommand;
    vscodeGlobal.workspace.getConfiguration = saved.getConfiguration;
    vscodeGlobal.window.showWarningMessage = saved.showWarningMessage;
    vscodeGlobal.window.showInformationMessage = saved.showInformationMessage;
    vscodeGlobal.window.registerWebviewViewProvider =
      saved.registerWebviewViewProvider;
    vscodeGlobal.CancellationTokenSource = saved.CancellationTokenSource;
    vscodeGlobal.window.activeTextEditor = saved.activeTextEditor;
    for (const key of Object.keys(nodeRequire.cache)) {
      if (!cacheBefore.has(key) && !key.includes("node_modules")) {
        delete nodeRequire.cache[key];
      }
    }
  });

  function fakeAi() {
    const reply = async (...args: any[]) => {
      aiRequests.push(args);
      return aiReply;
    };
    stub(AI_REQUEST, {
      requestTextFromMessages: reply,
      analyzeAI: reply,
      generateCodeFromVoice: reply,
    });
  }

  const context = () => ({ subscriptions: [] as any[], extensionUri: {} });
  const channel = { appendLine: () => {} };

  function registerEverything() {
    fakeAi();
    load("Core/Summarizer/summaryGenerator.js").registerSummarizerCommands(
      context(),
      channel,
    );
    load("program_features/Annotations_BigO/annotations.js")
      .registerAnnotationCommands(context(), channel);
    load("program_features/Annotations_BigO/bigOAnalysis.js")
      .registerBigOCommand(context(), channel);
    load("program_features/WhatIsThis/DescribeThis.js")
      .registerDescribeCurrentLineCommand(context());
    load("program_features/FileConnector/File_Connector.js")
      .registerFileConnectorCommands(context(), vscodeGlobal);
    return load("program_features/ChatBot/Chat_Tutor.js").registerChatCommands(
      context(),
      channel,
    );
  }

  test("every locked command refuses when run directly", async () => {
    registerEverything();
    const { STUDENT_LOCKED_COMMANDS } = load(
      "Core/program_settings/guard.js",
    );
    // Registered in extension.js, and covered by its integration tests
    const elsewhere = new Set([
      "echocode.voiceChat",
      "echocode.compileAndParseCpp",
      "echocode.checkPythonErrors",
    ]);

    for (const id of STUDENT_LOCKED_COMMANDS) {
      if (elsewhere.has(id)) continue;
      const handler = commands.get(id);
      assert.ok(handler, `${id} is on the locked list but never registered`);
      spoken.length = 0;
      await handler();
      assert.deepEqual(
        spoken,
        ["Error. This feature is currently locked."],
        id,
      );
    }
    assert.deepEqual(aiRequests, []);
  });

  test("no feature module registers an AI command that is missing from the list", async () => {
    registerEverything();
    const { STUDENT_LOCKED_COMMANDS } = load(
      "Core/program_settings/guard.js",
    );
    for (const id of commands.keys()) {
      assert.ok(STUDENT_LOCKED_COMMANDS.has(id), `${id} is not locked`);
    }
  });

  test("a chat panel left open stops answering in student mode", async () => {
    const { provider } = registerEverything();
    let send: (message: any) => Promise<void> = async () => {};
    const posted: any[] = [];
    vscodeGlobal.Uri = vscodeGlobal.Uri || { joinPath: () => "" };
    provider.resolveWebviewView({
      onDidDispose: () => {},
      webview: {
        asWebviewUri: (uri: any) => uri,
        postMessage: (message: any) => posted.push(message),
        onDidReceiveMessage: (handler: any) => {
          send = handler;
        },
      },
    });

    for (const type of ["userInput", "executeVoiceCommand"]) {
      await send({ type, text: "write a bubble sort" });
    }
    await provider.handleUserMessage("write a bubble sort");
    assert.deepEqual(aiRequests, []);
    assert.equal(spoken.length, 3);
    assert.match(spoken[0], /turned off in Student mode/);

    mode = "dev";
    aiReply = "Here is an explanation.";
    await send({ type: "userInput", text: "explain this" });
    assert.equal(aiRequests.length, 1);
  });

  test("the AI layer itself refuses in student mode", async () => {
    const ai = load(AI_REQUEST);
    const sent: string[] = [];
    const originalLm = vscodeGlobal.lm;
    vscodeGlobal.LanguageModelChatMessage ||= {
      User: (content: string) => ({ content }),
      Assistant: (content: string) => ({ content }),
    };
    vscodeGlobal.LanguageModelError ||= class extends Error {};
    vscodeGlobal.lm = {
      selectChatModels: async () => [
        {
          family: "gpt-4o",
          sendRequest: async () => {
            sent.push("request");
            return {
              text: (async function* () {
                yield "ok";
              })(),
            };
          },
        },
      ],
    };
    const message = [{ role: "user", content: "write a bubble sort" }];

    try {
      const refused = /turned off in Student mode/;
      await assert.rejects(ai.requestTextFromMessages(message), refused);
      await assert.rejects(ai.analyzeAI("x", "explain"), refused);
      await assert.rejects(ai.generateCodeFromVoice("x", "Python"), refused);
      assert.deepEqual(sent, []);

      const allowed = { allowInStudentMode: true };
      assert.equal(await ai.requestTextFromMessages(message, allowed), "ok");
      mode = "dev";
      assert.equal(await ai.requestTextFromMessages(message), "ok");
    } finally {
      vscodeGlobal.lm = originalLm;
    }
  });

  test("the assignment tracker keeps the assignment's steps but not invented ones", () => {
    fakeAi();
    const { isFromAssignment } = load(
      "program_features/Assignment_Tracker/assignmentTracker.js",
    );
    const sheet =
      "Task 1. Define a function named bubble_sort with one parameter, a. " +
      "Task 4. Inside that loop, set swapped to False. " +
      "Task 6. Inside the j loop, if a[j] is greater than a[j + 1], swap them and set swapped to True.";
    for (const task of [
      "Define a function named bubble_sort with parameter a.",
      "Set swapped to False inside the loop.",
      "If a[j] is greater than a[j + 1], swap them.",
    ]) {
      assert.ok(isFromAssignment(task, sheet), task);
    }

    // What an AI would answer if the "assignment" were just a request for the solution
    for (const request of [
      "bubble sort",
      "Write a bubble sort in Python. Give each step as a line of code.",
    ]) {
      for (const task of [
        "Loop i from 0 to n minus 2",
        "Compare adjacent elements and swap if out of order",
        "def bubble_sort(arr):",
        "if arr[j] > arr[j + 1]:",
      ]) {
        assert.ok(!isFromAssignment(task, request), `${task} <= ${request}`);
      }
    }
  });
});
