import React from "react";
import { Field } from "@astryxdesign/core/Field";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { Switch } from "@astryxdesign/core/Switch";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { AppSettings } from "@shared/rpc-types";
import { normalizeTypeAhead, resolveTypeAhead, type TypeAheadProvider, type TypeAheadSettings } from "@shared/type-ahead";
import { SettingsNote, SettingsSection } from "./settings-kit";

const PROVIDER_OPTIONS: Array<{ value: TypeAheadProvider; label: string }> = [
  { value: "sidebar", label: "자동 (Sidebar agent 또는 설정된 API)" },
  { value: "ollama", label: "Ollama" },
  { value: "openai", label: "OpenAI" },
  { value: "deepseek", label: "DeepSeek" },
  { value: "anthropic", label: "Claude 구독 (⌘J만)" },
  { value: "codex", label: "Codex (⌘J만)" },
];

const PROVIDER_LABEL: Record<string, string> = {
  ollama: "Ollama", openai: "OpenAI", deepseek: "DeepSeek", anthropic: "Claude 구독", codex: "Codex",
};

const DELAYS = [
  { value: "500", label: "0.5초" },
  { value: "900", label: "0.9초" },
  { value: "1500", label: "1.5초" },
  { value: "2500", label: "2.5초" },
];

/** Settings → AI → Type-ahead: grey next-words suggestions in the editor (saved with the page's Save button). */
export function TypeAheadSettingsSection({ settings, onChange }: {
  settings: AppSettings;
  onChange: (typeAhead: TypeAheadSettings) => void;
}) {
  const typeAhead = normalizeTypeAhead(settings.typeAhead);
  const resolved = resolveTypeAhead({ ...settings, typeAhead });
  const update = (patch: Partial<TypeAheadSettings>) => onChange({ ...typeAhead, ...patch });
  const delay = DELAYS.some((option) => option.value === String(typeAhead.delayMs))
    ? DELAYS
    : [...DELAYS, { value: String(typeAhead.delayMs), label: `${typeAhead.delayMs / 1000}초` }];

  return (
    <SettingsSection
      title="Type-ahead"
      description="글을 쓰다 멈추면 AI가 다음 말을 회색으로 제안합니다. Tab으로 받고, ⌥→로 한 단어만 받고, Esc나 계속 타이핑으로 무시합니다. ⌘J나 +++로 언제든 직접 요청할 수 있습니다."
    >
      <Switch
        label="Type-ahead 사용"
        description="꺼 두면 자동 제안도 ⌘J·+++ 요청도 하지 않습니다"
        value={typeAhead.enabled}
        onChange={(enabled) => update({ enabled })}
        labelPosition="start"
        labelSpacing="spread"
        width="100%"
      />
      {typeAhead.enabled && (
        <>
          <Field label="제안 시점" inputID="settings-type-ahead-trigger" description="자동: 문단 끝에서 멈추면 제안 · 직접: ⌘J나 +++를 입력할 때만" isGroupLabel>
            <SegmentedControl label="제안 시점" value={typeAhead.trigger} onChange={(trigger) => update({ trigger: trigger as TypeAheadSettings["trigger"] })}>
              <SegmentedControlItem value="auto" label="자동" />
              <SegmentedControlItem value="manual" label="직접 (⌘J · +++)" />
            </SegmentedControl>
          </Field>
          {typeAhead.trigger === "auto" && (
            <Selector
              label="멈춤 시간"
              description="입력을 멈추고 이만큼 지나면 제안을 요청합니다"
              value={String(typeAhead.delayMs)}
              onChange={(value) => { if (value) update({ delayMs: Number(value) }); }}
              options={delay}
            />
          )}
          <Selector
            label="모델 제공자"
            description="자동 제안은 빠른 API 모델이 맞습니다. Claude·Codex는 요청마다 CLI를 띄워 몇 초씩 걸리므로 ⌘J·+++ 요청에만 씁니다."
            value={typeAhead.provider}
            onChange={(value) => { if (value) update({ provider: value as TypeAheadProvider, model: "" }); }}
            options={PROVIDER_OPTIONS}
          />
          <TextInput
            label="모델"
            description="비워 두면 제공자의 기본 모델을 씁니다. 자동 제안에는 작고 빠른 모델이 좋습니다."
            value={typeAhead.model}
            onChange={(model) => update({ model })}
            placeholder={resolved.resolvedModel || "기본 모델"}
            hasSpellCheck={false}
          />
          <Switch
            label="프로젝트의 다른 문서 참고"
            description="documents/ 폴더의 다른 원고에서 지금 쓰는 문단과 관련된 단락, 문서 지도 요약, 용어집을 함께 보냅니다"
            value={typeAhead.useProject}
            onChange={(useProject) => update({ useProject })}
            labelPosition="start"
            labelSpacing="spread"
            width="100%"
          />
          <SettingsNote role="status">
            {`지금 설정으로는 ${PROVIDER_LABEL[resolved.resolvedProvider] ?? resolved.resolvedProvider}${resolved.resolvedModel ? ` · ${resolved.resolvedModel}` : ""}가 제안합니다.`}
            {typeAhead.trigger === "auto" && !resolved.autoAllowed ? " 이 제공자는 느려서 자동 제안 없이 ⌘J·+++ 요청에만 답합니다." : ""}
            {" AI가 일시정지되어 있거나 Observe 섹션에서는 제안하지 않습니다."}
          </SettingsNote>
        </>
      )}
    </SettingsSection>
  );
}
