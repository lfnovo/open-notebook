# Hallazgos

| Fecha | Severidad | Agente | Hallazgo |
|---|---|---|---|
| 2026-11-29 | media | clara | La shell del host exporta un `PYTHONPATH` (site-packages py3.14 de otra instalación) que envenena cualquier `uv run` del proyecto con imports de pydantic/langsmith ajenos al venv; hay que ejecutar los gates con `PYTHONPATH=""` (p.ej. `export PYTHONPATH="" && uv run pytest tests/`). No afecta a CI, solo a ejecución local en esta máquina. |
| 2026-11-30 | baja | clara | En SurrealDB SCHEMAFULL, un campo `option` omitido en el CREATE no aparece como clave `None` en el row devuelto por SELECT: el dict lo trae ausente. Leer campos opcionales con `row.get(...)` (o hidratar mediante el ObjectModel, que trae los defaults del modelo) en lugar de `row["campo"]`. Visto en tests/test_migration_29_research_candidate.py. |
