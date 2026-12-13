#!/usr/bin/env node
// Reads a Claude Code hook payload (JSON on stdin) and prints one field.
// Usage: node parse-payload.mjs <tool_name|command|files|content|prompt>
//   files   -> every file path in tool_input, one per line
//   content -> every text the tool would write (Write content, Edit new_string), joined
// Prints nothing for a missing field. Exits 0 even on bad JSON, printing nothing;
// the calling hook decides whether that is safe.

const field = process.argv[2];
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let p;
  try { p = JSON.parse(raw); } catch { return; }
  const input = p.tool_input ?? {};
  const edits = Array.isArray(input.edits) ? input.edits : [];
  switch (field) {
    case 'tool_name':
      process.stdout.write(String(p.tool_name ?? ''));
      break;
    case 'command':
      process.stdout.write(String(input.command ?? ''));
      break;
    case 'prompt':
      process.stdout.write(String(p.prompt ?? ''));
      break;
    case 'files': {
      const paths = [input.file_path, input.notebook_path, ...edits.map((e) => e.file_path)]
        .filter((x) => typeof x === 'string' && x.length > 0);
      process.stdout.write([...new Set(paths)].join('\n'));
      break;
    }
    case 'content': {
      const texts = [input.content, input.new_string, input.new_source, ...edits.map((e) => e.new_string)]
        .filter((x) => typeof x === 'string');
      process.stdout.write(texts.join('\n'));
      break;
    }
    default:
      break;
  }
});
