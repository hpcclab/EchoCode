const { guard } = require("../../Core/program_settings/guard");
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const {
  speakMessage,
} = require("../../Core/program_settings/speech_settings/speechHandler");
const {
  requestTextFromMessages,
} = require("../../Core/program_settings/program_settings/AIrequest");
const pdfParse = require("pdf-parse");
const mammoth = require("mammoth");

const { getMode } = require("../../Core/program_settings/mode");

// Words the AI may add when it shortens a step. Everything else has to come from the
// student's own document.
const TASK_FILLER = new Set(
  (
    "a an and any are as at be by call called check complete create declare define each " +
    "file for from function if in into is it its make method named new of on or program " +
    "should step student that the then this to use user using value variable when with " +
    "write your"
  ).split(" "),
);

function contentWords(text) {
  return (text.toLowerCase().match(/[a-z]+|\d+/g) || []).filter(
    (word) => !TASK_FILLER.has(word),
  );
}

/**
 * True when a task restates the assignment rather than adding to it. Without this, a file
 * containing only "bubble sort" would come back as the steps of a bubble sort.
 */
function isFromAssignment(task, assignmentText) {
  const source = new Set(contentWords(assignmentText));
  const inSource = (word) =>
    source.has(word) ||
    source.has(`${word}s`) ||
    source.has(word.replace(/(?:s|es|ed|ing)$/, ""));
  const words = contentWords(task);
  return (
    words.length > 0 && words.filter(inSource).length / words.length >= 0.75
  );
}

let taskList = [];
let currentTaskIndex = 0;
let completedTasks = new Set();

function resetTasks() {
  taskList = [];
  currentTaskIndex = 0;
  completedTasks.clear();
}

async function loadAssignmentFile() {
  vscode.window.showInformationMessage("Loading assignment file...");
  const fileUri = await vscode.window.showOpenDialog({
    canSelectMany: false,
    filters: {
      "Text files": ["txt"],
      "PDF files": ["pdf"],
      "Word documents": ["docx"],
      "All files": ["*"],
    },
    openLabel: "Open Assignment File",
  });

  if (!fileUri || fileUri.length === 0) {
    speakMessage("No file selected.");
    return;
  }

  const filePath = fileUri[0].fsPath;

  try {
    let text = "";
    if (filePath.endsWith(".pdf")) {
      // Copy into a Uint8Array that owns its memory. Small files come back as a slice
      // of Node's shared buffer pool, and pdf-parse's bundled pdf.js ignores the
      // slice's offset, reads the wrong bytes, and fails with "bad XRef entry".
      const dataBuffer = new Uint8Array(fs.readFileSync(filePath));
      const data = await pdfParse(dataBuffer);
      text = data.text;
    } else if (filePath.endsWith(".docx")) {
      const result = await mammoth.extractRawText({ path: filePath });
      text = result.value;
    } else {
      text = fs.readFileSync(filePath, "utf8");
    }
    await parseTasksWithAI(text);

    const outputPath = path.join(
      vscode.workspace.rootPath || __dirname,
      "generated_tasks.txt",
    );
    fs.writeFileSync(
      outputPath,
      taskList.map((t, i) => `Task ${i + 1}: ${t}`).join("\n"),
    );
    vscode.window.showInformationMessage(`Task list saved to ${outputPath}`);

    const outputChannel =
      vscode.window.createOutputChannel("EchoCode Task List");
    outputChannel.clear();
    outputChannel.appendLine("Generated Assignment Task List:");
    taskList.forEach((task, i) => {
      outputChannel.appendLine(`Task ${i + 1}: ${task}`);
    });
    outputChannel.show(true);
  } catch (err) {
    vscode.window.showErrorMessage("Failed to read file: " + err.message);
    speakMessage("Failed to read the selected file.");
  }
}

async function parseTasksWithAI(text) {
  try {
    const result = await requestTextFromMessages(
      [
        {
          role: "system",
          content:
            "You are helping a blind beginner Python student. Extract only the concrete steps required to complete the coding assignment below. Each step should be short and clear -- under 15 words. Format each step as a bullet point like '- [ ] Define a function named add().'",
        },
        { role: "user", content: text },
      ],
      {
        cancellationToken: new vscode.CancellationTokenSource().token,
        allowInStudentMode: true,
      },
    );

    parseTasksFromText(result, text);
  } catch (err) {
    vscode.window.showErrorMessage("AI parsing failed: " + err.message);
    speakMessage("Failed to parse tasks with AI.");
    parseTasksFromText(text);
  }
}

function parseTasksFromText(text, assignmentText = text) {
  resetTasks();

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- [ ]"));

  taskList = lines.map((line) => line.replace("- [ ]", "").trim());

  if (getMode() !== "dev") {
    const found = taskList.length;
    taskList = taskList.filter((task) => isFromAssignment(task, assignmentText));
    if (found > 0 && taskList.length === 0) {
      const message =
        "You're in Student mode, so I can only read steps that are written in your " +
        "assignment, and I didn't find any in this file.";
      vscode.window.showInformationMessage(message);
      speakMessage(message);
      return;
    }
  }

  speakMessage(`Loaded ${taskList.length} tasks from the assignment.`);
  vscode.window.showInformationMessage(
    `Assignment loaded with ${taskList.length} tasks.`,
  );
}

function readNextTask() {
  console.log("readNextTask called");
  vscode.window.showInformationMessage("Reading the next task...");
  while (
    currentTaskIndex < taskList.length &&
    completedTasks.has(currentTaskIndex)
  ) {
    currentTaskIndex++;
  }

  if (currentTaskIndex >= taskList.length) {
    speakMessage("All tasks completed.");
    return;
  }

  const task = taskList[currentTaskIndex];
  console.log(`Current task: ${task}`);
  speakMessage(`Task ${currentTaskIndex + 1}: ${task}`);
}

async function rescanUserCode() {
  vscode.window.showInformationMessage("Rescanning user code...");
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    speakMessage("No open code file to scan.");
    return;
  }

  const userCode = editor.document.getText();
  if (!userCode) {
    speakMessage("Open code file is empty.");
    return;
  }

  try {
    const assignmentText = taskList
      .map((task, i) => `Task ${i + 1}: ${task}`)
      .join("\n");

    const result = await requestTextFromMessages(
      [
        {
          role: "system",
          content:
            "You are helping a blind beginner Python student. Compare this assignment list to the student's code. Respond only with the task numbers that are already complete.",
        },
        { role: "user", content: `Assignment Tasks:\n${assignmentText}` },
        { role: "user", content: `User's Code:\n${userCode}` },
      ],
      {
        cancellationToken: new vscode.CancellationTokenSource().token,
        allowInStudentMode: true,
      },
    );

    updateCompletedTasksFromAI(result);
  } catch (err) {
    vscode.window.showErrorMessage("AI rescan failed: " + err.message);
    speakMessage("Failed to rescan code.");
  }
}

function updateCompletedTasksFromAI(responseText) {
  completedTasks.clear();

  const taskNumbers = responseText.match(/\d+/g);
  if (taskNumbers) {
    taskNumbers.forEach((num) => {
      const index = parseInt(num) - 1;
      if (index >= 0 && index < taskList.length) {
        completedTasks.add(index);
      }
    });
  }

  speakMessage(
    `Updated task completion based on your code. ${completedTasks.size} tasks completed.`,
  );
}

function readNextSequentialTask() {
  vscode.window.showInformationMessage("Reading the next sequential task...");
  if (taskList.length === 0) {
    speakMessage("No tasks loaded.");
    return;
  }

  let startingIndex = currentTaskIndex;
  let foundNext = false;

  do {
    currentTaskIndex = (currentTaskIndex + 1) % taskList.length;
    if (!completedTasks.has(currentTaskIndex)) {
      foundNext = true;
      break;
    }
  } while (currentTaskIndex !== startingIndex);

  if (foundNext) {
    const task = taskList[currentTaskIndex];
    speakMessage(`Task ${currentTaskIndex + 1}: ${task}`);
  } else {
    speakMessage("All tasks completed.");
  }
}

function markTaskComplete() {
  console.log("markTaskComplete called");
  if (taskList.length === 0) {
    speakMessage("No tasks loaded.");
    return;
  }

  if (currentTaskIndex < taskList.length) {
    completedTasks.add(currentTaskIndex);
    console.log(`Task ${currentTaskIndex + 1} marked as complete.`);
    speakMessage(`Task ${currentTaskIndex + 1} marked as complete.`);
    currentTaskIndex++;
  } else {
    speakMessage("All tasks are already completed.");
  }
}

// Register all assignment tracker commands
// Register all assignment tracker commands
function registerAssignmentTrackerCommands(context) {
  const loadAssignmentFileDisposable = vscode.commands.registerCommand(
    "echocode.loadAssignmentFile",
    guard("echocode.loadAssignmentFile", loadAssignmentFile),
  );

  // If you ALSO want to block rescan (it uses AI), wrap it too:
  const rescanUserCodeDisposable = vscode.commands.registerCommand(
    "echocode.rescanUserCode",
    guard("echocode.rescanUserCode", rescanUserCode),
  );

  // If you want this blocked as well, wrap it too (it reveals assignment steps):
  const readNextSequentialTaskDisposable = vscode.commands.registerCommand(
    "echocode.readNextSequentialTask",
    guard("echocode.readNextSequentialTask", readNextSequentialTask),
  );

  const readNextTaskDisposable = vscode.commands.registerCommand(
    "echocode.readNextTask",
    guard("echocode.readNextTask", readNextTask),
  );

  const markTaskCompleteDisposable = vscode.commands.registerCommand(
    "echocode.markTaskComplete",
    guard("echocode.markTaskComplete", markTaskComplete),
  );

  const disposable = vscode.Disposable.from(
    loadAssignmentFileDisposable,
    rescanUserCodeDisposable,
    readNextSequentialTaskDisposable,
    readNextTaskDisposable,
    markTaskCompleteDisposable,
  );

  context.subscriptions.push(disposable);
  return disposable;
}

module.exports = {
  registerAssignmentTrackerCommands,
  loadAssignmentFile,
  readNextTask,
  rescanUserCode,
  readNextSequentialTask,
  markTaskComplete,
  isFromAssignment,
};
