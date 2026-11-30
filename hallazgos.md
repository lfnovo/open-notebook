# Hallazgos

| Fecha | Severidad | Agente | Hallazgo |
|---|---|---|---|
| 2026-11-29 | media | clara | La shell del host exporta un `PYTHONPATH` (site-packages py3.14 de otra instalación) que envenena cualquier `uv run` del proyecto con imports de pydantic/langsmith ajenos al venv; hay que ejecutar los gates con `PYTHONPATH=""` (p.ej. `export PYTHONPATH="" && uv run pytest tests/`). No afecta a CI, solo a ejecución local en esta máquina. |
