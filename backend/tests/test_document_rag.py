import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock

from app.core.settings import Settings
from app.services.document_rag import _embedding_profile, _index_document, _page_heading, _retrieve_chunks, answer_document_question, cosine_similarity, iter_page_chunks
from app.services.gemini import GeminiServiceError


class AsyncCursor:
    def __init__(self, items):
        self.items = list(items)

    def sort(self, *_args):
        return self

    def __aiter__(self):
        self._iterator = iter(self.items)
        return self

    async def __anext__(self):
        try:
            return next(self._iterator)
        except StopIteration:
            raise StopAsyncIteration


class FakeCollection:
    def __init__(self, items=None):
        self.items = list(items or [])

    def find(self, query, _projection=None):
        return AsyncCursor([item.copy() for item in self.items if self._matches(item, query)])

    async def delete_many(self, query):
        self.items = [item for item in self.items if not self._matches(item, query)]

    async def insert_many(self, items, ordered=True):
        self.items.extend(item.copy() for item in items)

    async def count_documents(self, query):
        return sum(1 for item in self.items if self._matches(item, query))

    async def find_one(self, query, _projection=None):
        return next((item.copy() for item in self.items if self._matches(item, query)), None)

    async def update_one(self, query, update):
        item = next((item for item in self.items if self._matches(item, query)), None)
        if item is not None:
            item.update(update.get('$set', {}))

    @staticmethod
    def _matches(item, query):
        return all(
            (key == "$nor" and not any(FakeCollection._matches(item, clause) for clause in value))
            or (key == "page_number" and isinstance(value, dict) and all(
                (operator == "$gte" and item.get(key, 0) >= bound)
                or (operator == "$lte" and item.get(key, 0) <= bound)
                for operator, bound in value.items()
            ))
            or (key != "$nor" and item.get(key) == value)
            for key, value in query.items()
        )


class DocumentRagTests(unittest.IsolatedAsyncioTestCase):
    def test_chunks_keep_original_page_and_overlap_is_bounded(self):
        text = ' '.join(f'term{i}' for i in range(120))
        chunks = list(iter_page_chunks(23, text, chunk_characters=400, overlap_characters=900))
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(chunk['page_number'] == 23 for chunk in chunks))
        self.assertTrue(all(len(chunk['text']) <= 400 for chunk in chunks))
        self.assertIn('term119', chunks[-1]['text'])

    def test_cosine_similarity(self):
        self.assertAlmostEqual(cosine_similarity([1, 0], [4, 0]), 1.0)
        self.assertAlmostEqual(cosine_similarity([1, 0], [0, 1]), 0.0)
        self.assertEqual(cosine_similarity([1], [1, 2]), 0.0)

    def test_heading_metadata_only_uses_heading_shaped_lines(self):
        self.assertEqual(_page_heading("CHAPTER 3: METHODS\nThis paragraph describes the method."), "CHAPTER 3: METHODS")
        self.assertIsNone(_page_heading("This is a regular paragraph describing the contents of the document."))

    async def test_retrieval_stays_within_the_selected_pdf(self):
        settings = Settings(ai_provider='gemini')
        profile = _embedding_profile(settings)
        database = SimpleNamespace(document_chunks=FakeCollection([
            {"document_id": "pdf-a", "owner_id": "user-a", "document_sha256": "a", **profile, "chunk_index": 0, "page_number": 2, "section_title": "Methods", "text": "Methods for growing orchids in shade.", "embedding": [1.0, 0.0]},
            {"document_id": "pdf-b", "owner_id": "user-a", "document_sha256": "b", **profile, "chunk_index": 0, "page_number": 9, "section_title": "Methods", "text": "Methods for tuning a database index.", "embedding": [1.0, 0.0]},
        ]))
        first_pdf = await _retrieve_chunks(database, {"_id": "pdf-a", "sha256": "a"}, "user-a", [1.0, 0.0], "orchids", settings)
        self.assertEqual([item["page_number"] for item in first_pdf], [2])
        self.assertIn("orchids", first_pdf[0]["text"])

    async def test_chat_indexes_once_and_returns_only_valid_page_citations(self):
        document = {'_id': 'doc-1', 'sha256': 'sha-1'}
        page_text = 'Quantum mechanics describes the behavior of particles at microscopic scales. ' * 3
        old_openai_chunk = {
            'document_id': 'doc-1', 'owner_id': 'local-user', 'document_sha256': 'sha-1',
            'embedding_model': 'text-embedding-3-small', 'chunk_index': 0,
            'page_number': 17, 'text': 'legacy vector', 'embedding': [1.0, 0.0],
        }
        database = SimpleNamespace(
            pages=FakeCollection([{
                'document_id': 'doc-1', 'owner_id': 'local-user', 'page_number': 17,
                'has_text': True, 'text': page_text,
            }]),
            document_chunks=FakeCollection([old_openai_chunk]),
            documents=FakeCollection([{'_id': 'doc-1', 'owner_id': 'local-user', **document}]),
        )

        async def embedding_response(*, model, contents, config):
            data = [SimpleNamespace(values=[1.0] + [0.0] * 767) for _ in contents]
            return SimpleNamespace(embeddings=data)

        client = SimpleNamespace(
            models=SimpleNamespace(
                embed_content=AsyncMock(side_effect=embedding_response),
                generate_content=AsyncMock(return_value=SimpleNamespace(
                    text=json.dumps({'answer': 'It describes particle behavior.', 'pages': [17, 999, 17]})
                )),
            ),
        )
        settings = Settings(ai_provider='gemini', rag_chunk_characters=400, rag_chunk_overlap_characters=50, rag_min_similarity=0.1)

        result = await answer_document_question(
            database, document, owner_id='local-user', question='What is quantum mechanics?',
            history=[], client=client, settings=settings,
        )
        self.assertEqual(result['answer'], 'It describes particle behavior.')
        self.assertEqual(result['sources'], [{'page_number': 17, 'excerpt': database.document_chunks.items[0]['text'][:360]}])
        self.assertEqual(database.documents.items[0]['rag_index_status'], 'ready')
        self.assertTrue(all(item['embedding_provider'] == 'google' for item in database.document_chunks.items))
        self.assertEqual(client.models.embed_content.await_count, 2)
        self.assertEqual(client.models.generate_content.await_count, 1)
        self.assertEqual(database.document_chunks.items[0]['embedding_provider'], 'google')
        self.assertEqual(database.document_chunks.items[0]['embedding_dimension'], 768)
        self.assertEqual(client.models.embed_content.call_args_list[0].kwargs['config']['task_type'], 'RETRIEVAL_DOCUMENT')
        self.assertEqual(client.models.embed_content.call_args_list[1].kwargs['config']['task_type'], 'RETRIEVAL_QUERY')

        await answer_document_question(
            database, document, owner_id='local-user', question='Tell me more',
            history=[{'role': 'user', 'content': 'What is quantum mechanics?'}], client=client, settings=settings,
        )
        self.assertEqual(client.models.embed_content.await_count, 3)
        self.assertEqual(client.models.generate_content.await_count, 2)
        self.assertEqual(len(database.document_chunks.items), 1)

        outside_scope = await answer_document_question(
            database, document, owner_id='local-user', question='What is quantum mechanics?',
            history=[], page_start=18, page_end=18, client=client, settings=settings,
        )
        self.assertIn("couldn’t find enough relevant text", outside_scope['answer'])
        self.assertEqual(outside_scope['sources'], [])
        self.assertEqual(client.models.generate_content.await_count, 2)

    async def test_failed_gemini_reindex_preserves_legacy_vectors(self):
        document = {'_id': 'doc-fail', 'sha256': 'sha-fail'}
        legacy = {
            'document_id': 'doc-fail', 'owner_id': 'local-user', 'document_sha256': 'sha-fail',
            'embedding_model': 'text-embedding-3-small', 'chunk_index': 0,
            'page_number': 9, 'text': 'legacy vector', 'embedding': [1.0, 0.0],
        }
        database = SimpleNamespace(
            pages=FakeCollection([{
                'document_id': 'doc-fail', 'owner_id': 'local-user', 'page_number': 9,
                'has_text': True, 'text': 'This extracted page should be embedded after migration.',
            }]),
            document_chunks=FakeCollection([legacy]),
            documents=FakeCollection([{'_id': 'doc-fail', 'owner_id': 'local-user', **document}]),
        )
        client = SimpleNamespace(models=SimpleNamespace(
            embed_content=AsyncMock(side_effect=GeminiServiceError(429, 'Gemini quota reached.'))
        ))
        with self.assertRaises(GeminiServiceError):
            await _index_document(database, document, 'local-user', client, Settings(ai_provider='gemini'))
        self.assertEqual(database.document_chunks.items, [legacy])
        self.assertEqual(database.documents.items[0]['rag_index_status'], 'failed')


if __name__ == '__main__':
    unittest.main()
