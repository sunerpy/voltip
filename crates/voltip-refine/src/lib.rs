//! Dictation post-processing over an OpenAI-compatible chat-completions API (Groq, OpenAI,
//! vLLM, any gateway that speaks `POST {base}/chat/completions`).
//!
//! * [`RefineConfig`] — base URL (normalised to end in `/v1`), optional API key, model, timeout,
//!   the ceiling of `max_tokens`.
//! * [`Preset`] — what the clean-up does (docs/dictation.md §21): eight built-in presets, each a
//!   task, rules, examples and the shared [`OUTPUT_CONTRACT`], or the user's own instruction;
//!   [`output_token_budget`] sizes the answer by preset.
//! * [`RefineClient`] — one reqwest client; [`RefineClient::refine`] sends the 校对 prompt plus
//!   the raw transcript at `temperature 0.2` and returns a cleaned [`Refined`];
//!   [`RefineClient::refine_with`] takes the whole [`PromptHints`]: the take's preset and language,
//!   the user's dictionary terms ([`GLOSSARY_CLAUSE`]), the output language
//!   ([`output_language_block`], §21.7) and the take's context — app, window title, scene
//!   instruction ([`CONTEXT_CLAUSE`], [`INSTRUCTION_CLAUSE`], docs/dictation.md §18.5).
//! * [`RefineClient::edit`] — the voice edit (docs/dictation.md §19): [`EDIT_SYSTEM_PROMPT`] plus
//!   the selection and the spoken instruction in two blocks tagged with a per-request suffix
//!   ([`edit_user_message`]), `max_tokens` from [`edit_token_budget`], a cut-off answer refused as
//!   [`RefineError::Truncated`], the answer tidied by [`clean_edit_answer`].
//! * [`RefineClient::ask`] — the spoken question (docs/dictation.md §39.3): [`ASK_SYSTEM_PROMPT`]
//!   plus the question and an optional selection; the answer's first line says whether it replaces
//!   the selection or is shown ([`parse_ask_answer`]).
//! * [`RefineClient::translate`] — a selected text in another language (docs/dictation.md §39.11):
//!   [`TRANSLATE_SYSTEM_PROMPT`] plus the text; where the model chooses the language, the answer's
//!   first line names it ([`parse_translation`]).
//! * [`clean_answer`] — the post-processing (quotes, code fences, line endings), hardware-free.
//! * [`refine_request`] — the body [`RefineClient::refine_with`] posts, as JSON, without sending it:
//!   what the prompt evaluation sends (docs/refine-eval.md).
//! * [`RefineError`] — mirrors `voltip_asr::AsrError`, plus [`RefineError::EmptyAnswer`] for
//!   "the model said nothing", which callers treat as "use the raw text".
//!
//! TLS is rustls; nothing here knows a production hostname or key — the core injects them.

#![forbid(unsafe_code)]
#![warn(missing_docs)]
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used))]

mod ask;
mod chat;
mod client;
mod config;
mod error;
mod presets;
mod prompt;
mod translate;

pub use ask::{
    ASK_CONTEXT_CLAUSE, ASK_LANGUAGE_REMINDER, ASK_QUESTION_REMINDER, ASK_REMINDER, ASK_SYSTEM_PROMPT, AskRoute, ask_system_prompt, ask_user_message,
    parse_ask_answer,
};
pub use chat::ChatThinking;
pub use client::{
    Asked, RefineClient, Refined, Translated, chat_thinking_options, clean_answer, clean_edit_answer, edit_token_budget, list_models, refine_request,
};
pub use config::{DEFAULT_TIMEOUT, MAX_ERROR_BODY_CHARS, Metering, PURPOSE_HEADER, QUOTA_HEADER, ReasoningEffort, RefineApi, RefineConfig, normalize_base_url};
pub use error::{CLOSED_CODE, RefineError, is_quota_exhausted};
pub use presets::{BUILTIN_OUTPUT_CAP, MIN_OUTPUT_TOKENS, OUTPUT_CONTRACT, Preset, USER_OUTPUT_CAP, output_token_budget};
pub use prompt::{
    CONTEXT_CLAUSE, EDIT_CONTEXT_CLAUSE, EDIT_GLOSSARY_CLAUSE, EDIT_REMINDER, EDIT_SYSTEM_PROMPT, GLOSSARY_CLAUSE, INSTRUCTION_CLAUSE, MAX_CONTEXT_NAME_CHARS,
    MAX_CONTEXT_TITLE_CHARS, MAX_INSTRUCTION_CHARS, MAX_OUTPUT_LANGUAGE_CHARS, OUTPUT_LANGUAGE_HEAD, PromptContext, PromptHints, TEMPERATURE,
    clean_context_line, edit_nonce, edit_system_prompt, edit_user_message, output_language_block, output_language_name, system_prompt,
};
pub use translate::{TRANSLATE_CONTEXT_CLAUSE, TRANSLATE_SYSTEM_PROMPT, TranslateInto, parse_translation, translate_system_prompt, translate_user_message};
pub use voltip_reply::reason::Reason;
