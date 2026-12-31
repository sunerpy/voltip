import {
  MAX_DICTIONARIES,
  MAX_DICTIONARY_ENTRIES,
  enabledDictionaryIds,
  profileChoices,
  profileTitle,
  profileNameIssue,
  profileProblem,
  type DictionaryTarget,
} from "@voltip/shared";
import {
  DictionaryCover as BookIcon,
  Button,
  Dialog,
  Icon,
  Input,
  Menu,
  useBackend,
  useT,
  useUiState,
} from "@voltip/ui";
import { useState } from "react";
import "./book-choice.css";

export { DictionaryCover as BookIcon } from "@voltip/ui";

interface BookChoiceProps {
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  allowCreate?: boolean;
}

/** Choose where to write, independently of what the next recording uses. */
export function BookChoice({
  value,
  onChange,
  disabled = false,
  allowCreate = false,
}: BookChoiceProps) {
  const state = useUiState(),
    t = useT(),
    { backend } = useBackend();
  const profiles = profileChoices(state);
  const selected = profiles.find((p) => p.id === value);
  const title = selected ? profileTitle(selected, t) : t("dictionary.books.gone");
  const enabled = enabledDictionaryIds(state);
  const [create, setCreate] = useState<{ target: DictionaryTarget | null }>();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const issue = profileNameIssue(name, profiles);
  const dismiss = () => {
    if (!saving) setCreate(undefined);
  };
  const submit = async () => {
    if (!create || saving || issue) return;
    setSaving(true);
    setError("");
    try {
      const nextTitle = name.trim();
      await backend.dictionaryManage(create.target, { kind: "create_inactive", name: nextTitle });
      const current = await backend.getState();
      const created = current.dictionary_profiles?.profiles.find(
        (p) => p.name === nextTitle && !profiles.some((b) => b.id === p.id),
      );
      if (!created) throw Error("profile_stale");
      onChange(created.id);
      setCreate(undefined);
    } catch (e) {
      setError(profileProblem(e, t));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Menu
        label={t("dictionary.books.target")}
        triggerLabel={t("dictionary.books.destination", { name: title })}
        className="dict-destination"
        triggerClassName="dict-destination-trigger"
        side={allowCreate ? "top" : "bottom"}
        disabled={disabled || saving}
        title={title}
        trigger={
          <>
            {selected && <BookIcon id={selected.id} size={23} />}
            <strong data-user-text className="min-w-0 truncate">
              {title}
            </strong>
            <span className="grow" />
            {selected && (
              <small>
                {selected.count} / {MAX_DICTIONARY_ENTRIES}
              </small>
            )}
            <Icon name="chevronDown" size={15} />
          </>
        }
        sections={[
          {
            label: t("dictionary.books.target"),
            items: profiles.map((p) => ({
              kind: "radio" as const,
              id: p.id,
              checked: p.id === value,
              userText: true,
              label: profileTitle(p, t),
              title: profileTitle(p, t),
              mark: <BookIcon id={p.id} />,
              detail:
                t("dictionary.books.count", { n: p.count }) +
                (enabled.includes(p.id) ? " · " + t("dictionary.books.using") : ""),
            })),
          },
          ...(allowCreate && profiles.length < MAX_DICTIONARIES
            ? [
                {
                  items: [
                    {
                      id: "create",
                      label: t("dictionary.books.create"),
                      icon: "plus" as const,
                      kind: "action" as const,
                    },
                  ],
                },
              ]
            : []),
        ]}
        onSelect={(id) => {
          if (id === "create") {
            setName("");
            setError("");
            setCreate({ target: state.dictionary_profiles?.target ?? null });
          } else onChange(id);
        }}
      />
      <Dialog
        open={!!create}
        title={t("dictionary.profiles.new")}
        width={410}
        onClose={dismiss}
        actions={
          <>
            <Button onClick={dismiss} disabled={saving}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={saving || !!issue}
              onClick={() => void submit()}>
              {t("dictionary.books.newConfirm")}
            </Button>
          </>
        }>
        <Input
          label={t("dictionary.profiles.name")}
          value={name}
          placeholder={t("dictionary.profiles.placeholder")}
          data-autofocus=""
          disabled={saving}
          error={error || (issue && name ? profileProblem(issue, t) : undefined)}
          onChange={(e) => {
            setName(e.target.value);
            setError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <p className="mt-3 text-aux text-fg-muted">{t("dictionary.books.newHint")}</p>
      </Dialog>
    </>
  );
}
