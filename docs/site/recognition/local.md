---
description: The speech models that run on your computer, how to download them, and when Voltip uses the graphics card or the processor.
---

# Local recognition

With a local model, your recordings are recognised on your computer and no audio leaves it. Open **AI and models** in the sidebar, choose **Speech models** and click **This computer** to see the model library. Click **Download** beside a speech model. If it isn't already active when the download finishes, choose **Use this model** to switch to local recognition.

To switch between downloaded models later, open **Speech** under **In use** on the home page or click the speech model name in the title bar. To change the language or output mode, click **Recognition language and output** on the **Speech models** page.

<ScreenFigure src="/screens/local-en-light.webp" width="1440" height="900"
  alt="The This computer settings on the Speech models page: where the models are saved at the top, then the model in use, Balanced, and the ones to download: Accurate, Light, Light · Chinese and Medical dictation."
  caption="Speech models › This computer, with Qwen3-ASR 0.6B installed." />

## The models

| Model | Size | Languages | Runs on | Notes |
| --- | --- | --- | --- | --- |
| Qwen3-ASR 0.6B | 690 MB | 30 languages, detected automatically | GPU or CPU | Recommended. Writes the punctuation itself |
| Qwen3-ASR 1.7B | 1.7 GB | 30 languages, detected automatically | GPU or CPU | The most accurate, and slower. The same model the built-in service uses |
| SenseVoice Small | 240 MB | Chinese, English, Japanese, Korean, Cantonese | CPU | A small download. Writes punctuation and normalises numbers |
| Paraformer | 227 MB | Chinese, including dialects, mixed with English | CPU | More accurate on Chinese. Writes no punctuation; AI polish can add it |
| Medical dictation (MedASR) | 128 MB | English | GPU or CPU | Google's model for medical dictation. Recognises whole recordings only; needs your agreement to Google's terms before the download, see [Medical dictation](#medical-dictation) |
| Live preview | 169 MB | Chinese and English | CPU | Shows the words while you speak (**Local model preview**, see [Live text while you speak](/dictation/shortcuts#live-text-while-you-speak)). With the built-in service or a realtime model it only shows the words, and only while **Provider's live text** is off; while a fallback model that only recognises whole recordings stands in for a realtime model whose quota is used up, or any fallback model for the built-in service whose quota is used up, it shows its words with that switch on too, and dictation runs as **All at once**. With another provider or local recognition it only shows the words in **All at once**, while in **While you speak** and **Type as you speak** its sentences are the text, and the history names this model as the transcription model |

**Language** under **Settings → Speaking → Language and text** is passed to the models and services that accept one. Qwen3-ASR always detects the language itself; MedASR only recognises English.

When **Silence trimming** is on, a 1.8 MB silence detection model is downloaded with the first local model.

### Longer recordings

The longer the recording a local model recognises in one go, the more words it misses. In our tests with Chinese and English speech from the FLEURS test set, SenseVoice Small's Chinese character error rate was 8.9% at 30 seconds and 16.7% at 60 seconds; Qwen3-ASR 0.6B's English word error rate rose from 4.8% at 30 seconds to 10.7% at 60 seconds and 20.4% at 90 seconds, and Paraformer and Qwen3-ASR 1.7B also got clearly worse in English at 60 seconds. With every local model, recordings longer than 30 seconds are therefore split at pauses, recognised part by part and joined into one text. This happens automatically; recordings longer than 2 minutes are still recognised in parts while you record.

After you cancel a dictation, the next one does not wait for the cancelled recognition to finish: with SenseVoice or Paraformer, the cancelled recognition finishes in the background while the next dictation runs on a second copy of the model, or on the language or model you switched to; with Qwen3-ASR, it waits at most for the part being recognised. When a local model fails to recognise a recording, Voltip loads it afresh for the next one.

### Medical dictation

The **Medical dictation (English)** model is Google's MedASR, made for doctors dictating reports in English. Check everything it writes: it makes mistakes, and it is not a tool for diagnosis.

- **Before the download**, Voltip shows the main points of Google's Health AI Developer Foundations (HAI-DEF) terms of use, with links to the terms and to the prohibited use policy. **Agree and download** records your agreement on this computer only and starts the download; **Don't agree** downloads nothing. Until you agree, the card does not offer the manual download either.
- **Dictated punctuation and headings** become text: saying "period", "comma" or "new paragraph" writes the mark or the blank line, and a section heading such as "exam type" starts a line as `EXAM TYPE:`. Without dictated punctuation, MedASR writes ordinary punctuation itself.
- **Whole recordings only**: while MedASR is the speech model, every dictation runs as **All at once**, also when a scene asks for another output mode. Your output mode setting stays as it is.
- **Only for your own dictation**: the terms count serving the model to others as distributing it. So the [local service](/recognition/service) and `voltip-server` do not offer MedASR to other programs, and Voltip never picks it as a fallback model or when a quota runs out.
- **Speak close to the microphone at an even volume.** In our tests MedASR missed very quiet speech, and when the volume changed during a recording it could miss its beginning.
- **Long recordings and files are recognised in parts**, cut where you pause: a recording longer than 2 minutes while you record, and an [imported file](/dictation/history#import-audio-or-video) or a file recognised [from the command line](/reference/cli#without-a-window) in parts of 3 to 15 seconds. Where two parts meet, a heading does not start a new line and a new paragraph leaves no blank line. People usually pause before a heading, so in an imported file a heading often stays on the line before.

## Downloading

- Release packages download from the project's own mirror first, then from Hugging Face, then from hf-mirror.com. When a source is slow or unreachable, Voltip switches to the next one by itself. MedASR is not on the project's mirror: it comes from Hugging Face or hf-mirror.com only.
- The **Live preview** model is no longer on Hugging Face. After the project's mirror, it comes as one package from the sherpa-onnx project's releases on GitHub, and Voltip takes the model's files out of the package. A copy you already downloaded stays as it is.
- An interrupted download resumes where it stopped.
- Every file is checked against a SHA-256 hash before it is used.
- Before a download starts, Voltip checks that there is enough free disk space.

By default the models are stored in the `models` folder of Voltip's data folder ([where that is](/guide/updates#where-your-data-is-kept)); they can live in another folder too, see [Where the models are saved](#where-the-models-are-saved). Deleting a model on the Speech models page removes its files.

### Where the models are saved

When the system drive runs short of space, keep the models on another drive: under **This computer**, in **Location**, choose **Change…** and pick a folder. The downloaded models move along.

- Within one drive the move is instant. To another drive, Voltip first copies and checks every file, then switches to the new folder, and only then deletes the files in the old one. The page shows the progress, and **Cancel move** stops the copy.
- A move that does not finish (cancelled, not enough space, or another error) leaves the models where they were, ready to use.
- While the models move, they cannot be downloaded or deleted; while a model downloads, the location cannot change until the download finishes or you cancel it.
- An old file that is still in use and cannot be deleted yet is deleted the next time Voltip starts.
- When the chosen folder already holds a complete copy of a model, for example after reinstalling the system and choosing the old folder again, Voltip uses it as it is instead of copying.

**Restore default** moves the models back to the data folder. Models downloaded later are saved in the current location.

### Downloading by hand

When the app cannot download a model, for example on a network where only another device can reach the sources, download it by hand:

1. On the model's card, choose **Download by hand** to see the model's folder and the files it needs.
2. Open each file's address (Hugging Face or hf-mirror.com) in a browser, or copy it to download the file on another device, and save the file into the folder the card shows, under the same name. **Open folder** opens that folder, and **Copy path** copies its location.
3. Once every file is there, choose **Check and import**. Voltip checks each file's size and SHA-256. When they are all right, the model is ready to use; otherwise the card lists the files that are missing or wrong.

The **Live preview** model's card lists one package instead of its files: download it and put it into the folder as it is, without unpacking it. **Check and import** takes the model's files out of it and then deletes the package.

When the app downloads a model itself, it checks the files already in the folder first and downloads again any that are wrong.

## CPU or GPU

Under **This computer**, **Compute device** offers:

- **Auto** (default): the graphics card when this computer has one Voltip can use, otherwise the processor.
- **CPU**: always the processor. **CPU threads** sets how many it uses.
- **GPU**: the graphics card, and which one if there are several.

Only the two Qwen3-ASR models and MedASR use the graphics card: through Vulkan on Windows and Linux, which needs a graphics driver with Vulkan support, and through Metal on a Mac. SenseVoice, Paraformer and the **Live preview** model always run on the processor. If the graphics card cannot be used, Voltip falls back to the processor and dictation continues.

If the graphics card fails during recognition, Voltip recognises the recording again on the processor, and **Recognised on** in the [history](/dictation/history) details says so. After a second failure within 10 minutes, the processor is used until Voltip restarts.

The first run on a graphics card takes longer, because the driver prepares the model for it once: about 13 seconds on an NVIDIA L40S and about two minutes on a Tesla T4 in our measurements. Later runs start quickly.

### Measurements

Qwen3-ASR 0.6B recognising 16 seconds of Chinese speech, after the first run:

| Computer | Device | Loading | Recognition |
| --- | --- | --- | --- |
| Linux, NVIDIA L40S | GPU (Vulkan) | 0.58 s | 0.16 s |
| Linux, same computer | CPU, 8 threads | — | 2.87 s |
| Windows, NVIDIA Tesla T4 | GPU (Vulkan) | 1.6 s | 0.28 s |

SenseVoice Small (int8) recognised the same recording in 0.20 to 0.34 seconds on a 32-core server processor using 4 threads.

Voltip loads the selected model in the background when it starts and after each settings change, so the first dictation does not wait for it.

### Processor requirement

On x86 computers, Qwen3-ASR and MedASR need a processor with AVX2: Intel processors from 2013 (Haswell) on, and AMD processors from 2015 on. On an older processor, Voltip explains why the model cannot be loaded. **GPU** under **Compute device** cannot be selected there, and the hint about a Vulkan graphics driver does not apply: Qwen3-ASR cannot run on such a processor even with a graphics card. Use SenseVoice, Paraformer or a cloud service instead. Apple silicon Macs run the models natively.

## When a local model fails

On the **Speech models** page, click **Add fallback model** beside **Fallback models**. Choose **This computer** under **Provider**, select a downloaded speech model and click **Add**. If **This computer** is missing, download a local speech recognition model first. See [Also switch when a service fails](/recognition/cloud#also-switch-when-a-service-fails).

When a local model is selected, the following rules apply.

- Turn on both **When a model's quota runs out** and **Also switch when a service fails**. If the graphics card, memory or model fails and a second attempt on the processor also fails, the next local model in the list recognises the recording.
- The online providers in the list are not used: a failure of local recognition never uploads the recording. With only online providers in the list, the dictation reports the failure as before.
- Local models have no quota, so turning on **When a model's quota runs out** alone leaves the current model in use.

While the selected model is an online provider, a local model in the list can also take over when the quota runs out or the service fails.

## Chinese script

Some models write Traditional characters for Chinese speech. Under **Settings → Speaking → Language and text**, set **Chinese script** to **Simplified** (default), **Traditional** or **As recognised**. The conversion happens right after recognition, before the dictionary corrections.

## From the command line

The same models work without the app's window, for scripts and servers:

```bash
voltip-desktop --list-models
voltip-desktop --download-model qwen3-asr-0.6b
voltip-desktop --transcribe-file sample.wav --json
voltip-desktop --list-compute
```

See [Command line](/reference/cli) for every option.
