import re
from pathlib import Path
from typing import Any

import pytest
from surrealdb import AsyncSurreal


@pytest.mark.asyncio
async def test_search_guide_probes_recent_chunk() -> None:
    guide = Path("docs/3-USER-GUIDE/search.md").read_text()
    section = guide.partition("### New sources missing from a custom HNSW index")[2]
    examples = re.findall(r"```surql\n(.*?)\n *```", section, re.DOTALL)
    assert len(examples) == 3
    sample, probe, rebuild = examples

    db: Any
    async with AsyncSurreal("mem://") as db:
        await db.use("guide", "search")
        await db.query("CREATE source_embedding:old SET embedding = [1.0, 0.0]")
        await db.query(
            "DEFINE INDEX idx_embed_hnsw ON source_embedding FIELDS embedding "
            "HNSW DIMENSION 2 DIST COSINE"
        )
        await db.query(
            "CREATE source_embedding:new SET source = source:recent, embedding = [0.0, 1.0]"
        )
        (chunk,) = await db.query(sample)
        assert str(chunk["id"]) == "source_embedding:new"
        query = probe.replace("[1.0, 0.0]", str(chunk["embedding"]))
        await db.query(query)
        assert await db.query(rebuild) is None
        results = await db.query_raw(query)
        hits = results["result"][-1]["result"]
        assert any(
            hit["id"] == chunk["id"] and hit["similarity"] == pytest.approx(1.0)
            for hit in hits
        )
