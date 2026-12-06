#!/usr/bin/env python3
"""One-shot download from the official Hub; this process never receives notes or API keys."""
import os
from pathlib import Path
import sys
from service import DEFAULT_MODEL, DEFAULT_REVISION, validate_model_reference


def main():
    model = os.environ.get("EMBEDDING_MODEL", DEFAULT_MODEL)
    revision = os.environ.get("EMBEDDING_REVISION", DEFAULT_REVISION)
    validate_model_reference(model, revision)
    from huggingface_hub import snapshot_download
    snapshot = Path(snapshot_download(
        repo_id=model,
        revision=revision,
        cache_dir=os.environ.get("EMBEDDING_CACHE_DIR", "/models"),
        local_files_only=os.environ.get("HF_HUB_OFFLINE", "0") == "1",
        allow_patterns=["*.json", "*.safetensors", "vocab.txt", "merges.txt", "*.model"],
        max_workers=2,
    ))
    if not (snapshot / "config.json").is_file() or not any(snapshot.glob("*.safetensors")):
        raise ValueError("pinned snapshot lacks config or safetensors weights")
    print("pinned embedding model cached; inference readiness is checked separately", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"model download unavailable ({type(error).__name__}); check official Hub access, pinned revision and cache permissions", file=sys.stderr)
        raise SystemExit(1) from None
