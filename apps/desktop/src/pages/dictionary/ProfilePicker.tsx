import {
  activeDictionary,
  profileChoices,
  profileNameIssue,
  profileProblem,
  profileTitle,
  recordingDictionary,
  MAX_DICTIONARIES,
  MAX_PROFILE_NAME,
  PERSONAL_DICTIONARY,
  type ProfileAction,
  type DictionaryTarget,
} from "@voltip/shared";
import {
  Button,
  Dialog,
  Icon,
  Input,
  Menu,
  Segmented,
  Select,
  useBackend,
  useT,
  useUiState,
} from "@voltip/ui";
import { type ReactNode, useState } from "react";

import { useShell } from "../../app/shell-context";

type Form = {
  kind: "create" | "duplicate" | "rename" | "delete" | "choose";
  target: DictionaryTarget | null;
};

/** At most a few short names are a one-click choice. Long lists get the same keyboard and
 * focus handling as other searchable dialogs, without squeezing the entry table. */
export function ProfilePicker({
  locked = false,
  compact = false,
  advanced,
  trial = false,
}: {
  locked?: boolean;
  compact?: boolean;
  advanced?: ReactNode;
  trial?: boolean;
}) {
  const { backend } = useBackend();
  const shell = useShell();
  const state = useUiState();
  const t = useT();
  const [form, setForm] = useState<Form>();
  const [name, setName] = useState("");
  const [replacement, setReplacement] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const target = state.dictionary_profiles?.target ?? null;
  const profiles = profileChoices(state);
  const active = target?.id ?? PERSONAL_DICTIONARY;
  const title = activeDictionary(state, t);
  const recording = recordingDictionary(state, t);
  const others = profiles.filter((p) => p.id !== active);
  const count = state.dictionary.length;
  const canCreate = profiles.length < MAX_DICTIONARIES;
  const inline = profiles.length <= 4 && profiles.every((p) => profileTitle(p, t).length <= 14);
  const issue = profileNameIssue(name, profiles, form?.kind === "rename" ? active : undefined);
  const first = profiles.length === 1 && !target && count === 0;
  const label = t(first ? "dictionary.profiles.title" : "dictionary.profiles.active");
  const begin = (kind: Form["kind"]) => {
    setName(
      kind === "rename"
        ? title
        : kind === "duplicate"
          ? t("dictionary.profiles.defaultCopy", { name: title })
          : "",
    );
    setError("");
    setReplacement(others[0]?.id ?? "");
    setForm({ kind, target });
  };
  const dismiss = () => {
    if (!saving) setForm(undefined);
  };
  const change = async (action: ProfileAction) => {
    if (locked || saving) return;
    setSaving(true);
    setError("");
    try {
      await backend.dictionaryManage(form ? form.target : target, action);
      setForm(undefined);
    } catch (e) {
      const message = profileProblem(e, t);
      if (form) setError(message);
      else shell.toast({ message, duration: 4200, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };
  const pick = (id: string) => {
    if (id === active) dismiss();
    else void change({ kind: "select", id });
  };
  const submit = () => {
    if (!form || form.kind === "choose" || saving) return;
    if (form.kind === "delete") {
      if (replacement) void change({ kind: "delete", id: active, replacement });
    } else if (!issue) {
      if (form.kind === "create") void change({ kind: "create", name: name.trim() });
      else void change({ kind: form.kind, id: active, name: name.trim() });
    }
  };
  const naming = form !== undefined && form.kind !== "delete" && form.kind !== "choose";
  const action =
    form?.kind === "rename"
      ? t("common.save")
      : form?.kind === "duplicate"
        ? t("dictionary.profiles.copy")
        : form?.kind === "delete"
          ? t("dictionary.profiles.remove")
          : t("dictionary.profiles.create");
  const heading =
    form?.kind === "choose"
      ? t("dictionary.profiles.choose")
      : form?.kind === "delete"
        ? t("dictionary.profiles.removeQuestion", { name: title })
        : form?.kind === "rename"
          ? t("dictionary.profiles.rename")
          : form?.kind === "duplicate"
            ? t("dictionary.profiles.duplicate")
            : t("dictionary.profiles.new");
  const hits = profiles.filter((p) =>
    profileTitle(p, t).toLowerCase().includes(name.trim().toLowerCase()),
  );
  const options = profiles.map((p) => ({
    value: p.id,
    label: profileTitle(p, t),
    disabled: locked || saving,
  }));
  const status = recording
    ? t("dictionary.profiles.later", { previous: recording, name: title })
    : locked
      ? t("dictionary.profiles.locked")
      : undefined;
  if (trial) {
    return profiles.length === 1 ? (
      <span className="vocab-book-name" data-user-text title={title}>
        {title}
      </span>
    ) : (
      <Select
        size="sm"
        className="vocab-book-select"
        data-user-text=""
        aria-label={t("dictionary.profiles.active")}
        title={locked ? t("rules.finishEditing") : (status ?? title)}
        options={options}
        value={active}
        onChange={pick}
        disabled={locked || saving}
      />
    );
  }
  const selector =
    inline && !compact ? (
      <Segmented
        value={active}
        label={label}
        options={options}
        onChange={pick}
        className="h-auto! max-w-full [&>button]:h-auto [&>button]:min-h-7"
      />
    ) : (
      <Button
        size="sm"
        variant="outline"
        onClick={() => begin("choose")}
        disabled={locked || saving}
        aria-label={t("dictionary.profiles.choose")}
        title={title}
        className="max-w-full">
        <span className="max-w-full truncate" data-user-text>
          {title}
        </span>
        <Icon name="chevronDown" size={14} />
      </Button>
    );
  if (compact && profiles.length < 2) return null;
  return (
    <>
      <div
        className="flex min-w-0 flex-col gap-1.5"
        data-testid={compact ? "home-profiles" : "dictionary-profiles"}>
        <div className={compact ? "flex flex-wrap items-center gap-2" : "vocab-profiles"}>
          <span className="mr-1 inline-flex items-center gap-2 text-aux font-medium text-fg-muted">
            {compact && <Icon name="book" size={16} />}
            {label}
          </span>
          {first ? null : profiles.length === 1 ? (
            <span className="min-w-0 truncate text-body font-semibold" data-user-text>
              {title}
            </span>
          ) : (
            selector
          )}
          {!compact && (
            <>
              <Button
                size="sm"
                variant="text"
                icon="plus"
                disabled={!canCreate || locked || saving}
                onClick={() => begin("create")}>
                {t("dictionary.profiles.new")}
              </Button>
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {advanced}
                <Menu
                  label={t("dictionary.profiles.manage")}
                  trigger={<Icon name="more" size={17} />}
                  align="end"
                  triggerClassName="inline-flex size-8 items-center justify-center rounded-control text-fg-muted hover:bg-inset"
                  sections={[
                    {
                      items: [
                        {
                          kind: "action",
                          id: "rename",
                          icon: "edit",
                          label: t("dictionary.profiles.rename"),
                        },
                        {
                          kind: "action",
                          id: "duplicate",
                          icon: "copy",
                          label: t("dictionary.profiles.duplicate"),
                          disabled: !canCreate,
                        },
                      ],
                    },
                    {
                      items: [
                        {
                          kind: "action",
                          id: "delete",
                          icon: "trash",
                          label: t("dictionary.profiles.remove"),
                          disabled: profiles.length === 1,
                        },
                      ],
                    },
                  ]}
                  disabled={locked || saving}
                  onSelect={(id) => {
                    if (id === "rename" || id === "delete" || id === "duplicate") begin(id);
                  }}
                />
              </div>
            </>
          )}
        </div>
        {status && (
          <div className="text-aux text-fg-muted" role="status">
            {status}
          </div>
        )}
      </div>
      <Dialog
        open={form !== undefined}
        title={heading}
        onClose={dismiss}
        scrollBody
        actions={
          <>
            <Button variant="outline" disabled={saving} onClick={dismiss}>
              {t("common.cancel")}
            </Button>
            {form?.kind !== "choose" && (
              <Button
                variant={form?.kind === "delete" ? "danger" : "primary"}
                disabled={
                  saving || (naming && !!issue) || (form?.kind === "delete" && !replacement)
                }
                onClick={submit}>
                {action}
              </Button>
            )}
          </>
        }>
        <div className="flex min-w-0 flex-col gap-3">
          {naming && (
            <>
              <Input
                label={t("dictionary.profiles.name")}
                placeholder={t("dictionary.profiles.placeholder")}
                data-autofocus=""
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError("");
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submit();
                  }
                }}
                error={
                  !name || !issue
                    ? undefined
                    : issue === "profile_duplicate"
                      ? t("dictionary.profiles.duplicateError")
                      : t("dictionary.profiles.nameError", { max: MAX_PROFILE_NAME })
                }
              />
              {form.kind !== "rename" && (
                <p className="text-aux text-fg-muted">
                  {t(
                    form.kind === "duplicate"
                      ? "dictionary.profiles.copyHelp"
                      : "dictionary.profiles.single",
                  )}
                </p>
              )}
            </>
          )}
          {form?.kind === "delete" && (
            <>
              <p className="text-body">{t("dictionary.profiles.removeNote", { count })}</p>
              <Select
                label={t("dictionary.profiles.replacement")}
                value={replacement}
                onChange={setReplacement}
                options={others.map((p) => ({ value: p.id, label: profileTitle(p, t) }))}
              />
            </>
          )}
          {form?.kind === "choose" && (
            <>
              <Input
                data-autofocus=""
                icon="search"
                aria-label={t("dictionary.profiles.search")}
                placeholder={t("dictionary.profiles.search")}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              {!hits.length && (
                <p className="text-aux text-fg-muted">{t("dictionary.profiles.empty")}</p>
              )}
              {hits.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="flex min-h-10 w-full items-center gap-3 rounded-control px-3 text-left text-body hover:bg-inset aria-pressed:bg-inset"
                  aria-pressed={p.id === active}
                  disabled={saving}
                  onClick={() => pick(p.id)}>
                  <span data-user-text className="min-w-0 grow wrap-anywhere">
                    {profileTitle(p, t)}
                  </span>
                  <span className="text-aux tabular-nums text-fg-muted">
                    {t("dictionary.countBadge", { n: p.count })}
                  </span>
                  {p.id === active && <Icon name="check" size={15} />}
                </button>
              ))}
            </>
          )}
          {error && (
            <div className="text-aux text-danger" role="alert">
              {error}
            </div>
          )}
        </div>
      </Dialog>
    </>
  );
}
