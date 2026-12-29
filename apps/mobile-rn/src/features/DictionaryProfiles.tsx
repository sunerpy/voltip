import { useState } from "react";
import { View } from "react-native";
import { Text } from "react-native-paper";
import {
  MAX_DICTIONARIES,
  MAX_PROFILE_NAME,
  PERSONAL_DICTIONARY,
  activeDictionary,
  profileChoices,
  profileNameIssue,
  profileProblem,
  profileTitle,
  recordingDictionary,
  type ProfileAction,
  type DictionaryTarget,
} from "@voltip/shared";
import { useBackend, useUiState } from "../backend/BackendProvider";
import { useT } from "../backend/i18n";
import { useShell } from "../shell";
import { Button, IconButton } from "../ui/Button";
import { FullScreenDialog } from "../ui/FullScreenDialog";
import { Hint, Section } from "../ui/kit";
import { SelectField } from "../ui/Select";
import { TextInput } from "../ui/TextField";

type Editor = {
  mode: "create" | "rename" | "duplicate" | "delete" | "manage";
  target: DictionaryTarget | null;
};

/** Local books only. A mirrored computer dictionary remains a read-only snapshot. */
export function DictionaryProfiles({ onSelected }: { onSelected: () => void }) {
  const t = useT();
  const state = useUiState();
  const { backend } = useBackend();
  const shell = useShell();
  const [editor, setEditor] = useState<Editor>();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [replacement, setReplacement] = useState("");
  const [busy, setBusy] = useState(false);
  const target = state.dictionary_profiles?.target ?? null;
  const active = target?.id ?? PERSONAL_DICTIONARY;
  const profiles = profileChoices(state);
  const choices = profiles.map((p) => ({
    value: p.id,
    label: profileTitle(p, t),
    description: t("dictionary.countBadge", { n: p.count }),
  }));
  const others = choices.filter((p) => p.value !== active);
  const label = activeDictionary(state, t);
  const earlier = recordingDictionary(state, t);
  const issue = profileNameIssue(value, profiles, editor?.mode === "rename" ? active : undefined);
  const full = profiles.length >= MAX_DICTIONARIES;
  const change = async (action: ProfileAction) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await backend.dictionaryManage(editor ? editor.target : target, action);
      setEditor(undefined);
      if (action.kind !== "rename") onSelected();
    } catch (e) {
      const message = profileProblem(e, t);
      if (editor) setError(message);
      else shell.toast(message, "danger");
    } finally {
      setBusy(false);
    }
  };
  const begin = (mode: Editor["mode"]) => {
    setValue(
      mode === "rename"
        ? label
        : mode === "duplicate"
          ? t("dictionary.profiles.defaultCopy", { name: label })
          : "",
    );
    setReplacement(others[0]?.value ?? "");
    setEditor({ mode, target });
    setError("");
  };
  const submit = () => {
    if (!editor || editor.mode === "manage") return;
    if (editor.mode === "delete") void change({ kind: "delete", id: active, replacement });
    else if (!issue) {
      if (editor.mode === "create") void change({ kind: "create", name: value.trim() });
      else void change({ kind: editor.mode, id: active, name: value.trim() });
    }
  };
  const title =
    editor?.mode === "create"
      ? t("dictionary.profiles.new")
      : editor?.mode === "rename"
        ? t("dictionary.profiles.rename")
        : editor?.mode === "duplicate"
          ? t("dictionary.profiles.duplicate")
          : editor?.mode === "delete"
            ? t("dictionary.profiles.remove")
            : t("dictionary.profiles.manage");
  return (
    <>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <View style={{ flex: 1 }}>
            <SelectField
              label={t("dictionary.profiles.active")}
              value={active}
              options={choices}
              disabled={!others.length || busy}
              onChange={(id) => void change({ kind: "select", id })}
            />
          </View>
          <IconButton
            testID="profile-create"
            accessibilityLabel={t("dictionary.profiles.new")}
            icon="plus"
            onPress={() => begin("create")}
            disabled={busy || full}
          />
          <IconButton
            testID="profile-manage"
            accessibilityLabel={t("dictionary.profiles.manage")}
            icon="dots-horizontal"
            onPress={() => begin("manage")}
            disabled={busy}
          />
        </View>
        {earlier && (
          <Hint>{t("dictionary.profiles.later", { previous: earlier, name: label })}</Hint>
        )}
      </View>
      {editor && (
        <FullScreenDialog
          title={title}
          visible
          testID="profile-editor"
          onClose={() => {
            if (!busy) setEditor(undefined);
          }}
          action={
            editor.mode === "manage"
              ? undefined
              : {
                  label: editor.mode === "delete" ? t("common.delete") : t("common.save"),
                  disabled: busy || (editor.mode === "delete" ? !replacement : !!issue),
                  onPress: submit,
                }
          }>
          {editor.mode === "manage" ? (
            <Section title={label} padded>
              <Button icon="pencil-outline" onPress={() => begin("rename")}>
                {t("dictionary.profiles.rename")}
              </Button>
              <Button icon="content-copy" disabled={full} onPress={() => begin("duplicate")}>
                {t("dictionary.profiles.duplicate")}
              </Button>
              <Button
                icon="trash-can-outline"
                disabled={!others.length}
                onPress={() => begin("delete")}>
                {t("dictionary.profiles.remove")}
              </Button>
            </Section>
          ) : editor.mode === "delete" ? (
            <>
              <Text variant="titleMedium">
                {t("dictionary.profiles.removeQuestion", { name: label })}
              </Text>
              <Hint>{t("dictionary.profiles.removeNote", { count: state.dictionary.length })}</Hint>
              <SelectField
                label={t("dictionary.profiles.replacement")}
                value={replacement}
                options={others}
                onChange={setReplacement}
              />
            </>
          ) : (
            <>
              <TextInput
                mode="outlined"
                label={t("dictionary.profiles.name")}
                placeholder={t("dictionary.profiles.placeholder")}
                testID="profile-name"
                autoFocus
                value={value}
                onChangeText={(v) => {
                  setValue(v);
                  setError("");
                }}
              />
              {value && issue ? (
                <Hint tone="danger">
                  {issue === "profile_name"
                    ? t("dictionary.profiles.nameError", { max: MAX_PROFILE_NAME })
                    : t("dictionary.profiles.duplicateError")}
                </Hint>
              ) : null}
              {editor.mode !== "rename" && (
                <Hint>
                  {t(
                    editor.mode === "duplicate"
                      ? "dictionary.profiles.copyHelp"
                      : "dictionary.profiles.single",
                  )}
                </Hint>
              )}
            </>
          )}
          {!!error && <Hint tone="danger">{error}</Hint>}
        </FullScreenDialog>
      )}
    </>
  );
}
