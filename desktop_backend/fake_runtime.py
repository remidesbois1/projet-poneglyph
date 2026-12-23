"""Stand-ins for torch and transformers, so the server logic is testable without either."""

import contextlib
import sys
import types
from unittest import mock


class FakeTensor:
    def __init__(self, values):
        self.values = list(values)
        self.shape = (1, len(self.values))

    def is_floating_point(self):
        return False

    def to(self, **_kwargs):
        return self

    def __getitem__(self, item):
        return self.values[item[1]]


class FakeProcessor:
    image_processor = types.SimpleNamespace(default_to_square=True)

    def __init__(self):
        self.tokenizer = types.SimpleNamespace(
            eos_token="<eos>", eos_token_id=2, pad_token_id=None, padding_side="right"
        )
        self.prompts = []

    @classmethod
    def from_pretrained(cls, _model_dir, **options):
        assert options == {"trust_remote_code": False, "local_files_only": True}
        return cls()

    def apply_chat_template(self, messages, **_options):
        texts = [part["text"] for part in messages[0]["content"] if part["type"] == "text"]
        self.prompts.append(texts[0] if texts else None)
        return "rendered"

    def __call__(self, text, images, return_tensors):
        return {"input_ids": FakeTensor([10, 11, 12])}

    def decode(self, token_ids, skip_special_tokens=True):
        assert token_ids == [200, 201], "only the generated tokens must be decoded"
        return FakeModel.output_text


class FakeModel:
    output_text = "Bonjour !"
    generation_error = None

    def __init__(self):
        self.config = types.SimpleNamespace(use_cache=False)
        self.generation_config = types.SimpleNamespace()
        self.model = types.SimpleNamespace(language_model=types.SimpleNamespace(layers=[]))

    @classmethod
    def from_pretrained(cls, _model_dir, **options):
        assert options["trust_remote_code"] is False
        assert options["local_files_only"] is True
        assert options["use_safetensors"] is True
        return cls()

    def eval(self):
        return self

    def to(self, **_kwargs):
        return self

    def generate(self, **options):
        assert options["do_sample"] is False
        if FakeModel.generation_error is not None:
            raise FakeModel.generation_error
        return FakeTensor([10, 11, 12, 200, 201])


def fake_torch():
    unavailable = types.SimpleNamespace(is_available=lambda: False)
    return types.SimpleNamespace(
        __version__="fake",
        float32="float32",
        float16="float16",
        bfloat16="bfloat16",
        cuda=unavailable,
        backends=types.SimpleNamespace(mps=unavailable),
        inference_mode=contextlib.nullcontext,
    )


@contextlib.contextmanager
def fake_runtime(server):
    """Load and run models with fakes; every model counts as installed."""
    qwen = types.ModuleType("transformers.models.qwen3_5.modeling_qwen3_5")
    for name in ("FusedRMSNormGated", "chunk_gated_delta_rule", "fused_recurrent_gated_delta_rule"):
        setattr(qwen, name, None)
    package = types.ModuleType("transformers.models.qwen3_5")
    package.modeling_qwen3_5 = qwen
    transformers = types.ModuleType("transformers")
    transformers.AutoProcessor = transformers.LightOnOcrProcessor = FakeProcessor
    transformers.AutoModelForImageTextToText = FakeModel
    transformers.LightOnOcrForConditionalGeneration = FakeModel
    modules = {
        "transformers": transformers,
        "transformers.models": types.ModuleType("transformers.models"),
        "transformers.models.qwen3_5": package,
        "transformers.models.qwen3_5.modeling_qwen3_5": qwen,
    }
    torch = fake_torch()
    FakeModel.output_text = "Bonjour !"
    FakeModel.generation_error = None
    try:
        with (
            mock.patch.dict(sys.modules, modules),
            mock.patch.object(server, "get_torch", lambda: torch),
            mock.patch.object(server, "ensure_model_integrity"),
        ):
            yield
    finally:
        for state in server.model_states.values():
            server.clear_loaded_model_state(state)
            state["load_error"] = state["last_inference_error"] = state["integrity_error"] = None
