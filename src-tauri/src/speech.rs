// Instant dictation: Windows' own speech recognizer (the one behind Win+H
// voice typing) hears the microphone and hands words over while the person is
// still talking - a guess for the phrase under way, then the settled phrase
// after each pause. No recording leaves the app for our server and nothing is
// billed per request.
//
// It needs Windows' "Online speech recognition" switch (Settings > Privacy &
// security > Speech). With it off, `speech_start` says "privacy" and the
// composer falls back to recording a clip for the server's speech model.
//
// The words go to the window as `speech://words` events, each carrying the
// whole take so far, so the box can simply replace what it showed last time.

use tauri::AppHandle;

#[cfg(windows)]
mod engine {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex;
    use tauri::Emitter;
    use windows::Foundation::{TimeSpan, TypedEventHandler};
    use windows::Media::SpeechRecognition::{
        SpeechContinuousRecognitionCompletedEventArgs, SpeechContinuousRecognitionResultGeneratedEventArgs,
        SpeechContinuousRecognitionSession, SpeechRecognitionHypothesisGeneratedEventArgs,
        SpeechRecognitionResultStatus, SpeechRecognizer,
    };

    /// Windows refuses dictation while the online speech switch is off.
    const PRIVACY_NOT_ACCEPTED: i32 = 0x8004_5509_u32 as i32;

    /// One take: the settled phrases so far, and the guess for the one under way.
    #[derive(Default)]
    struct Words {
        settled: Vec<String>,
        guess: String,
    }

    impl Words {
        fn text(&self) -> String {
            let mut all: Vec<&str> = self.settled.iter().map(String::as_str).collect();
            if !self.guess.is_empty() {
                all.push(&self.guess);
            }
            all.join(" ")
        }
    }

    struct Live {
        recognizer: SpeechRecognizer,
        session: SpeechContinuousRecognitionSession,
    }

    static LIVE: Mutex<Option<Live>> = Mutex::new(None);
    static WORDS: Mutex<Words> = Mutex::new(Words { settled: Vec::new(), guess: String::new() });
    static TAKE: Mutex<u64> = Mutex::new(0);

    fn current_take() -> u64 {
        *TAKE.lock().unwrap()
    }

    fn send(app: &AppHandle, take: u64, done: bool) {
        let text = WORDS.lock().unwrap().text();
        let _ = app.emit("speech://words", json!({ "take": take, "text": text, "done": done }));
    }

    /// 100-nanosecond ticks, as WinRT counts time.
    fn seconds(value: f64) -> TimeSpan {
        TimeSpan { Duration: (value * 10_000_000.0) as i64 }
    }

    pub fn start(app: AppHandle) -> Result<u64, String> {
        stop_now();
        let take = {
            let mut take = TAKE.lock().unwrap();
            *take += 1;
            *take
        };
        *WORDS.lock().unwrap() = Words::default();

        let failed = |error: windows::core::Error| {
            if error.code().0 == PRIVACY_NOT_ACCEPTED {
                "privacy".to_string()
            } else {
                format!("Windows speech recognition could not start: {}", error.message())
            }
        };
        let recognizer = SpeechRecognizer::new().map_err(failed)?;
        let compiled = recognizer.CompileConstraintsAsync().and_then(|op| op.get()).map_err(failed)?;
        if compiled.Status().map_err(failed)? != SpeechRecognitionResultStatus::Success {
            return Err("Windows speech recognition is not set up for dictation".into());
        }
        // A short gap closes a phrase so it settles quickly; the take itself
        // only ends when the composer says so.
        if let Ok(timeouts) = recognizer.Timeouts() {
            let _ = timeouts.SetEndSilenceTimeout(seconds(0.5));
            let _ = timeouts.SetBabbleTimeout(seconds(0.0));
        }

        let guess_app = app.clone();
        recognizer
            .HypothesisGenerated(&TypedEventHandler::<SpeechRecognizer, SpeechRecognitionHypothesisGeneratedEventArgs>::new(
                move |_, args| {
                    if current_take() != take {
                        return Ok(());
                    }
                    if let Ok(args) = args.ok() {
                        let text = args.Hypothesis()?.Text()?.to_string();
                        WORDS.lock().unwrap().guess = text;
                        send(&guess_app, take, false);
                    }
                    Ok(())
                },
            ))
            .map_err(failed)?;

        let session = recognizer.ContinuousRecognitionSession().map_err(failed)?;
        let _ = session.SetAutoStopSilenceTimeout(seconds(120.0));
        let phrase_app = app.clone();
        session
            .ResultGenerated(&TypedEventHandler::<
                SpeechContinuousRecognitionSession,
                SpeechContinuousRecognitionResultGeneratedEventArgs,
            >::new(move |_, args| {
                if current_take() != take {
                    return Ok(());
                }
                if let Ok(args) = args.ok() {
                    let result = args.Result()?;
                    let text = result.Text()?.to_string();
                    let mut words = WORDS.lock().unwrap();
                    words.guess.clear();
                    if result.Status()? == SpeechRecognitionResultStatus::Success && !text.trim().is_empty() {
                        words.settled.push(text.trim().to_string());
                    }
                    drop(words);
                    send(&phrase_app, take, false);
                }
                Ok(())
            }))
            .map_err(failed)?;
        let end_app = app.clone();
        session
            .Completed(&TypedEventHandler::<
                SpeechContinuousRecognitionSession,
                SpeechContinuousRecognitionCompletedEventArgs,
            >::new(move |_, args| {
                if current_take() != take {
                    return Ok(());
                }
                let status = args.ok().ok().and_then(|args| args.Status().ok());
                {
                    // The guess for the last phrase stands if it never settled.
                    let mut words = WORDS.lock().unwrap();
                    let guess = std::mem::take(&mut words.guess);
                    if !guess.trim().is_empty() {
                        words.settled.push(guess.trim().to_string());
                    }
                }
                send(&end_app, take, true);
                if !matches!(status, Some(SpeechRecognitionResultStatus::Success) | Some(SpeechRecognitionResultStatus::UserCanceled)) {
                    let _ = end_app.emit("speech://trouble", json!({ "take": take, "status": format!("{status:?}") }));
                }
                Ok(())
            }))
            .map_err(failed)?;

        session.StartAsync().and_then(|op| op.get()).map_err(failed)?;
        *LIVE.lock().unwrap() = Some(Live { recognizer, session });
        Ok(take)
    }

    /// Finish the take: the phrase under way settles, then `done` arrives.
    pub fn stop() {
        let live = LIVE.lock().unwrap().take();
        if let Some(live) = live {
            if live.session.StopAsync().and_then(|op| op.get()).is_err() {
                let _ = live.session.CancelAsync().and_then(|op| op.get());
            }
            drop(live.recognizer);
        }
    }

    /// Drop a take without waiting for its words.
    fn stop_now() {
        if let Some(live) = LIVE.lock().unwrap().take() {
            let _ = live.session.CancelAsync().and_then(|op| op.get());
        }
    }

    pub fn cancel() {
        *TAKE.lock().unwrap() += 1;
        stop_now();
    }
}

/// Start hearing words; the take number tags this take's `speech://words`.
/// "privacy" means Windows' online speech switch is off.
#[tauri::command]
pub async fn speech_start(app: AppHandle) -> Result<u64, String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(move || engine::start(app))
            .await
            .map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("unavailable".into())
    }
}

#[tauri::command]
pub async fn speech_stop() -> Result<(), String> {
    #[cfg(windows)]
    tokio::task::spawn_blocking(engine::stop).await.map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn speech_cancel() -> Result<(), String> {
    #[cfg(windows)]
    tokio::task::spawn_blocking(engine::cancel).await.map_err(|error| error.to_string())?;
    Ok(())
}
