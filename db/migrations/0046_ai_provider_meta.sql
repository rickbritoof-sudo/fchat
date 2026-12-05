-- Second LLM provider: Meta Model API (Muse), next to OpenRouter. Additive only.
-- `model` keeps meaning "the OpenRouter model"; the Meta model has its own column.
alter table ai_settings add column if not exists provider text not null default 'openrouter';
alter table ai_settings drop constraint if exists ai_settings_provider_check;
alter table ai_settings add constraint ai_settings_provider_check check (provider in ('openrouter', 'meta'));
alter table ai_settings add column if not exists meta_api_key_enc bytea;                 -- Meta key, AES-256-GCM like api_key_enc
alter table ai_settings add column if not exists meta_model text not null default 'muse-spark-1.3';
