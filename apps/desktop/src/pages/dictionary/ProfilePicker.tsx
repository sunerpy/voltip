import {
  activeDictionary,
  dictionaryNames,
  enabledDictionaryIds,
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
  DictionaryOrder,
  Select,
  useBackend,
  useT,
  useUiState,
} from "@voltip/ui";
import { type ReactNode, useState } from "react";

import { BookIcon } from "./BookChoice";
import { useRouter } from "../../app/router";
import { useShell } from "../../app/shell-context";

type Form = {
  kind: "create" | "duplicate" | "rename" | "delete" | "choose" | "enabled";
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
  const { navigate } = useRouter();
  const [chosen, setChosen] = useState<string[]>([]);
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
  const enabled = enabledDictionaryIds(state);
  const listening = dictionaryNames(state, enabled, t);
  const changed = chosen.join() !== enabled.join();
  const inline =
    profiles.length <= 3 &&
    profiles.reduce((n, p) => n + Array.from(profileTitle(p, t)).length, 0) <= 18;
  const setInvalid = !chosen.length || chosen.some((id) => !profiles.some((p) => p.id === id));
  const issue = profileNameIssue(name, profiles, form?.kind === "rename" ? active : undefined);
  const first = profiles.length === 1 && !target && count === 0;
  const label = t(first ? "dictionary.profiles.title" : "dictionary.profiles.active");
  const begin = (kind: Form["kind"]) => {
    setChosen(enabled);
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
  const scenes = () => {
    dismiss();
    navigate({ name: "settings", section: "ai", anchor: "scenes" });
  };
  const submit = () => {
    if (!form || form.kind === "choose" || saving) return;
    if (form.kind === "enabled") {
      if (!setInvalid) void change({ kind: "set_enabled", ids: chosen });
    } else if (form.kind === "delete") {
      if (replacement) void change({ kind: "delete", id: active, replacement });
    } else if (!issue) {
      if (form.kind === "create") void change({ kind: "create", name: name.trim() });
      else void change({ kind: form.kind, id: active, name: name.trim() });
    }
  };
  const naming =
    form !== undefined &&
    (form.kind === "rename" || form.kind === "duplicate" || form.kind === "create");
  const action =
    form?.kind === "rename" || form?.kind === "enabled"
      ? t("common.save")
      : form?.kind === "duplicate"
        ? t("dictionary.profiles.copy")
        : form?.kind === "delete"
          ? t("dictionary.profiles.remove")
          : t("dictionary.profiles.create");
  const heading =
    form?.kind === "enabled"
      ? t("dictionary.books.set")
      : form?.kind === "choose"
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
    ? t("dictionary.profiles.later", { previous: recording, name: listening })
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
        title={locked ? t("rules.finishEditing") : (status ?? listening)}
        options={options.map((option) =>
          option.value === active && enabled.length > 1
            ? { ...option, label: option.label + " +" + (enabled.length - 1) }
            : option,
        )}
        value={active}
        onChange={pick}
        disabled={locked || saving}
      />
    );
  }
  const selector = (
    <Button
      size="sm"
      variant="outline"
      onClick={() => begin("choose")}
      disabled={locked || saving}
      aria-label={t("dictionary.profiles.choose")}
      title={listening}
      className="dict-choose-one">
      {!compact && <BookIcon id={active} />}
      <span className="min-w-0 truncate" data-user-text>
        {title}
      </span>
      {enabled.length > 1 && <span className="dict-extra-count">+{enabled.length - 1}</span>}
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
          {compact ? (
            <>
              <span className="mr-1 inline-flex items-center gap-2 text-aux font-medium text-fg-muted">
                <Icon name="book" size={16} />
                {label}
              </span>
              {selector}
            </>
          ) : (
            <>
              <span className="dict-shelf-label">{t("dictionary.books.listen")}</span>
              {inline && (
                <div className="dict-shelf" role="radiogroup" aria-label={label}>
                  {options.map((item, i) => {
                    const priority = enabled.indexOf(item.value);
                    const primary = item.value === active;
                    return (
                      <button
                        key={item.value}
                        role="radio"
                        type="button"
                        aria-checked={primary}
                        aria-label={item.label}
                        disabled={item.disabled}
                        className="dict-shelf-book"
                        data-included={priority >= 0}
                        title={
                          primary
                            ? t("dictionary.books.primary")
                            : t("dictionary.profiles.switchTo", { name: item.label })
                        }
                        onClick={() => pick(item.value)}
                        onKeyDown={(event) => {
                          const move =
                            event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                          if (!move) return;
                          const next = options[(i + move + options.length) % options.length];
                          if (next) {
                            event.preventDefault();
                            pick(next.value);
                          }
                        }}>
                        <BookIcon id={item.value} size={26} />
                        <span className="truncate" data-user-text>
                          {item.label}
                        </span>
                        <span className="dict-priority" aria-hidden>
                          {enabled.length > 1 && priority >= 0 ? (
                            priority + 1
                          ) : (
                            <Icon name="check" size={12} />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              {profiles.length > 1 && (
                <div className={inline ? "dict-shelf-short" : "dict-shelf-long"}>{selector}</div>
              )}
            </>
          )}
          {!compact && (
            <>
              <Button
                size="sm"
                variant="text"
                className="dict-create"
                icon="plus"
                disabled={!canCreate || locked || saving}
                onClick={() => begin("create")}>
                {t("dictionary.profiles.new")}
              </Button>
              <div className="dict-shelf-tools">
                <Button
                  variant="outline"
                  size="sm"
                  icon="book"
                  disabled={saving || locked}
                  title={listening}
                  className="dict-enable"
                  aria-label={t("dictionary.books.set")}
                  onClick={() => begin("enabled")}>
                  {enabled.length === 1
                    ? t("dictionary.books.enabled")
                    : t("dictionary.books.group", { n: enabled.length })}
                  <Icon name="chevronDown" size={14} />
                </Button>
                {advanced}
                <Menu
                  label={t("dictionary.profiles.manage")}
                  trigger={
                    <>
                      <Icon name="sliders" size={16} />
                      <span>{t("dictionary.books.management")}</span>
                      <Icon name="chevronDown" size={13} />
                    </>
                  }
                  align="end"
                  triggerClassName="dict-tool"
                  sections={[
                    {
                      items: [
                        {
                          kind: "action",
                          id: "scenes",
                          icon: "sliders",
                          label: t("dictionary.books.link"),
                        },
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
                    if (id === "scenes") scenes();
                    else if (id === "rename" || id === "delete" || id === "duplicate") begin(id);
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
                  saving ||
                  (form?.kind === "enabled" && setInvalid) ||
                  (naming && !!issue) ||
                  (form?.kind === "delete" && !replacement)
                }
                onClick={submit}>
                {action}
              </Button>
            )}
          </>
        }>
        <div className="flex min-w-0 flex-col gap-3">
          {form?.kind === "enabled" && (
            <>
              <DictionaryOrder value={chosen} onChange={setChosen} disabled={saving} />
              <p className="text-aux text-fg-muted">{t("dictionary.books.editPrimary")}</p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-aux text-fg-muted">
                  {t(changed ? "dictionary.books.linkDirty" : "dictionary.books.linkHelp")}
                </span>
                <Button variant="text" size="sm" disabled={saving || changed} onClick={scenes}>
                  {t("dictionary.books.link")}
                  <Icon name="chevronRight" size={14} />
                </Button>
              </div>
            </>
          )}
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
                  {enabled.includes(p.id) && (
                    <span className="text-caption text-fg-muted">
                      {enabled.length > 1 ? enabled.indexOf(p.id) + 1 : null}
                      <Icon name="check" size={15} />
                    </span>
                  )}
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
