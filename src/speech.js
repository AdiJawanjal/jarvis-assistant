import { spawn } from 'node:child_process';

/**
 * Speak text aloud using Windows built-in System.Speech.Synthesis.
 * Text is passed via an environment variable to avoid shell injection.
 */
export function speakText(text) {
  return new Promise((resolve) => {
    const clean = String(text || '').trim();
    if (!clean) {
      resolve({ ok: true, skipped: true });
      return;
    }
    if (process.platform !== 'win32') {
      resolve({ ok: false, error: 'Windows System.Speech is only available on Windows.' });
      return;
    }

    const psScript = [
      'Add-Type -AssemblyName System.Speech',
      '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      '$synth.Rate = 1',
      '$synth.Speak($env:JARVIS_SPEAK_TEXT)',
      '$synth.Dispose()'
    ].join('; ');

    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        env: { ...process.env, JARVIS_SPEAK_TEXT: clean },
        windowsHide: true,
        stdio: 'ignore'
      }
    );

    child.on('error', (err) => resolve({ ok: false, error: err.message }));
    child.on('close', (code) => resolve({ ok: code === 0, code }));
  });
}

/**
 * Listen once for a short voice utterance using Windows SpeechRecognitionEngine.
 * Fails gracefully if no microphone or Windows speech recognizer is configured.
 */
export function listenOnce(timeoutSeconds = 6) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, error: 'Speech recognition helper requires Windows.' });
      return;
    }

    const psScript = [
      'Add-Type -AssemblyName System.Speech',
      '$rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine',
      '$rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))',
      '$rec.SetInputToDefaultAudioDevice()',
      `$res = $rec.Recognize([TimeSpan]::FromSeconds(${Math.max(1, Number(timeoutSeconds) || 6)}))`,
      'if ($res -ne $null) { Write-Output $res.Text }',
      '$rec.Dispose()'
    ].join('; ');

    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { windowsHide: true }
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => resolve({ ok: false, error: err.message }));
    child.on('close', (code) => {
      const text = stdout.trim();
      if (code === 0 && text) {
        resolve({ ok: true, text });
      } else {
        resolve({
          ok: false,
          error: stderr.trim() || 'No speech recognized (check microphone or Windows Speech settings).'
        });
      }
    });
  });
}
