import json
import re
import unittest
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pymupdf
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from bson import ObjectId
from unittest.mock import patch

from app.api.routes.artifacts import router as artifacts_router
from app.api.dependencies import get_current_user
from app.core.settings import Settings
from app.schemas.artifacts import QuestionsRequest
from app.services.document_generation import (
    GenerationOutputError,
    _call_json,
    _prepare_evidence,
    cache_key,
    generate_artifact,
)
from app.services.gemini import GeminiServiceError


class AsyncCursor:
    def __init__(self, items):
        self.items = list(items)

    def sort(self, *_args):
        return self

    def skip(self, count):
        self.items = self.items[count:]
        return self

    def limit(self, count):
        self.items = self.items[:count]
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

    async def find_one(self, query, _projection=None):
        item = next((item.copy() for item in self.items if self._matches(item, query)), None)
        return item

    async def count_documents(self, query):
        return sum(1 for item in self.items if self._matches(item, query))

    @staticmethod
    def _matches(item, query):
        return all(item.get(key) == value for key, value in query.items())


class FakeGeminiModels:
    def __init__(self):
        self.calls = []

    async def generate_content(self, **kwargs):
        self.calls.append(kwargs)
        instruction = kwargs['config'].system_instruction
        name = re.search(r'task named ([a-z_]+)', instruction).group(1)
        content = kwargs['contents']
        if name == 'document_evidence_sections':
            groups = re.findall(r'SOURCE SECTION \d+ \(document section \d+; pages ([\d, ]+)\):\n([\s\S]*?)(?=\n\nSOURCE SECTION|$)', content)
            sections = []
            for page_text, _source in groups:
                pages = [int(value) for value in re.findall(r'\d+', page_text)]
                cited_page = pages[0]
                sections.append({
                    'title': 'Photosynthesis and energy',
                    'summary': {'text': 'The source describes photosynthesis and energy transfer.', 'pages': [cited_page]},
                    'facts': [
                        {'text': f'The source section discusses photosynthesis, chlorophyll, and energy transfer in plants (evidence detail {index}).', 'pages': [cited_page]}
                        for index in range(12)
                    ],
                })
            return SimpleNamespace(text=json.dumps({'sections': sections}))
        if name == 'merged_document_evidence':
            sections_in = json.loads(content)
            pages = sorted({page for section in sections_in for page in section['pages']})
            return SimpleNamespace(text=json.dumps({'sections': [{
                'title': 'Combined evidence',
                'summary': {'text': 'Combined page-cited evidence.', 'pages': pages[:12]},
                'facts': [{'text': 'Photosynthesis converts light energy into chemical energy.', 'pages': pages[:12]}],
            }]}))
        pages_match = re.search(r'Page-cited evidence map .*?:\n([\s\S]+)$', content)
        pages = [1]
        if pages_match:
            evidence = json.loads(pages_match.group(1))
            pages = sorted({page for section in evidence for page in section['pages']})[:12] or [1]
        citation = {'text': 'Photosynthesis converts light energy into chemical energy.', 'pages': pages}
        if name == 'document_summary':
            result = {
                'overview': citation,
                'section_summaries': [{'title': 'Energy conversion', 'summary': citation}],
                'important_points': [citation], 'keywords': ['photosynthesis', 'light energy'],
                'key_takeaways': [citation], 'unavailable': '',
            }
        elif name == 'document_notes':
            result = {'topics': [{
                'title': 'Photosynthesis', 'overview': citation,
                'definitions': [{'term': 'Photosynthesis', 'definition': 'A light-driven process that stores energy in chemical form.', 'pages': pages}],
                'key_concepts': [citation], 'advantages': [], 'disadvantages': [], 'examples': [citation],
                'exam_explanation': citation,
            }], 'unavailable': ''}
        else:
            result = {
                'multiple_choice': [{'question': 'What does photosynthesis convert?', 'options': ['Light to chemical energy', 'Heat to sound', 'Water to metal', 'Air to stone'], 'correct_option': 0, 'explanation': 'The source states that light energy is converted into chemical energy.', 'pages': pages}],
                'short_answer': [{'question': 'What is the energy outcome?', 'answer': 'Chemical energy is stored.', 'pages': pages}],
                'long_answer': [{'question': 'Explain the energy conversion.', 'answer_outline': 'Describe how light energy becomes stored chemical energy.', 'pages': pages}],
                'unavailable': '',
            }
        return SimpleNamespace(text=json.dumps(result))


@asynccontextmanager
async def _client_context(client):
    yield client


class DocumentGenerationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        pdf = pymupdf.open()
        page = pdf.new_page()
        page.insert_text((72, 72), 'Photosynthesis converts light energy into chemical energy. Chlorophyll captures light in plant cells.')
        self.pdf_bytes = pdf.tobytes()
        pdf.close()

    def _page_records(self, pdf_bytes, document_id='doc-test'):
        pdf = pymupdf.open(stream=pdf_bytes, filetype='pdf')
        records = []
        for index, page in enumerate(pdf):
            records.append({
                'document_id': document_id,
                'owner_id': 'local-user',
                'page_number': index + 1,
                'text': page.get_text('text').strip(),
                'has_text': bool(page.get_text('text').strip()),
            })
        pdf.close()
        return records

    async def test_all_three_artifact_types_use_real_pdf_text_and_valid_page_citations(self):
        pages = FakeCollection(self._page_records(self.pdf_bytes))
        document = {'_id': 'doc-test', 'sha256': 'sha-test', 'original_filename': 'photosynthesis.pdf'}
        client = SimpleNamespace(models=FakeGeminiModels())
        settings = Settings(ai_provider='gemini')

        summary = await generate_artifact(
            pages, document, owner_id='local-user', kind='summary',
            config={'summary_type': 'short', 'length': 'balanced'}, client=client, settings=settings,
        )
        notes = await generate_artifact(
            pages, document, owner_id='local-user', kind='notes',
            config={'style': 'exam', 'length': 'balanced'}, client=client, settings=settings,
        )
        questions = await generate_artifact(
            pages, document, owner_id='local-user', kind='questions',
            config={'count': 3, 'difficulty': 'medium', 'question_types': ['multiple_choice', 'short_answer', 'long_answer']},
            client=client, settings=settings,
        )

        self.assertIn('Photosynthesis', summary['overview']['text'])
        self.assertEqual(summary['overview']['pages'], [1])
        self.assertEqual(notes['topics'][0]['definitions'][0]['pages'], [1])
        self.assertEqual(len(questions['multiple_choice'][0]['options']), 4)
        self.assertEqual(questions['multiple_choice'][0]['pages'], [1])
        self.assertEqual(questions['short_answer'][0]['pages'], [1])
        self.assertEqual(questions['long_answer'][0]['pages'], [1])
        self.assertFalse(questions['unavailable'])

    async def test_long_document_evidence_is_reduced_to_fit_final_context(self):
        long_pdf = pymupdf.open()
        for page_number in range(24):
            page = long_pdf.new_page()
            page.insert_text((60, 60), (f'Page {page_number + 1} discusses photosynthesis, chlorophyll, light energy, and chemical energy. ' * 40))
        records = self._page_records(long_pdf.tobytes(), 'doc-long')
        long_pdf.close()
        for record in records:
            record['text'] = ('This page discusses photosynthesis, chlorophyll, light energy, and chemical energy. ' * 70)[:3800]
            record['has_text'] = True
        client = SimpleNamespace(models=FakeGeminiModels())
        settings = Settings(ai_provider='gemini', generation_section_characters=4000, generation_reduce_chars=8000, generation_final_context_chars=16000)
        evidence = await _prepare_evidence(FakeCollection(records), {'_id': 'doc-long'}, 'local-user', client, settings)
        self.assertTrue(any('task named merged_document_evidence' in call['config'].system_instruction for call in client.models.calls))
        page_set = {page for section in evidence for page in section['pages']}
        self.assertTrue(page_set)
        self.assertLessEqual(len(json.dumps(evidence)), settings.generation_final_context_chars)

    async def test_unreadable_model_output_becomes_a_handled_generation_error(self):
        client = SimpleNamespace(models=SimpleNamespace(generate_content=AsyncMock(return_value=SimpleNamespace(text='not json'))))
        with self.assertRaises(GenerationOutputError):
            await _call_json(client, Settings(ai_provider='gemini'), task_name='test', instructions='test', content='test', schema={'type': 'object'}, max_output_tokens=50)


class GenerationValidationTests(unittest.TestCase):
    @staticmethod
    def authenticate_test_app(app):
        async def test_user(request: Request):
            request.state.owner_id = 'local-user'
            return {'_id': 'local-user'}
        app.dependency_overrides[get_current_user] = test_user

    def test_question_type_duplicates_are_rejected(self):
        with self.assertRaises(ValueError):
            QuestionsRequest(question_types=['multiple_choice', 'multiple_choice'])

    def test_generation_endpoint_reports_missing_provider_configuration(self):
        document_id = ObjectId()
        app = FastAPI()
        self.authenticate_test_app(app)
        app.include_router(artifacts_router, prefix='/api/v1')
        app.state.documents = FakeCollection([{
            '_id': document_id,
            'owner_id': 'local-user',
            'status': 'ready',
            'sha256': 'sha-test',
        }])
        app.state.generated_artifacts = FakeCollection()
        app.state.pages = FakeCollection()
        with patch('app.api.routes.artifacts.get_settings', return_value=Settings(ai_provider='gemini', gemini_api_key=None)):
            with TestClient(app) as client:
                response = client.post(f'/api/v1/documents/{document_id}/summaries', json={'summary_type': 'short', 'length': 'balanced'})
        self.assertEqual(response.status_code, 503)
        self.assertIn('GEMINI_API_KEY', response.json()['detail'])

    def test_cached_artifact_is_returned_without_an_ai_client_call(self):
        document_id = ObjectId()
        config = {'summary_type': 'short', 'length': 'balanced'}
        settings = Settings(ai_provider='gemini', gemini_api_key='test-key')
        artifact = {
            '_id': ObjectId(), 'document_id': document_id, 'owner_id': settings.default_owner_id,
            'document_sha256': 'sha-test', 'type': 'summary',
            'config_key': cache_key('summary', config, settings), 'config': config,
            'result': {'overview': {'text': 'Cached', 'pages': [1]}}, 'created_at': datetime.now(timezone.utc),
        }
        app = FastAPI()
        self.authenticate_test_app(app)
        app.include_router(artifacts_router, prefix='/api/v1')
        app.state.documents = FakeCollection([{
            '_id': document_id, 'owner_id': settings.default_owner_id, 'status': 'ready', 'sha256': 'sha-test',
        }])
        app.state.generated_artifacts = FakeCollection([artifact])
        with patch('app.api.routes.artifacts.get_settings', return_value=settings), patch(
            'app.api.routes.artifacts.gemini_client', side_effect=AssertionError('Cache should skip provider')
        ):
            with TestClient(app) as client:
                response = client.post(f'/api/v1/documents/{document_id}/summaries', json=config)
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['cached'])
        self.assertEqual(response.json()['result']['overview']['text'], 'Cached')

    def test_invalid_provider_output_returns_a_handled_api_error(self):
        document_id = ObjectId()
        settings = Settings(ai_provider='gemini', gemini_api_key='test-key')
        app = FastAPI()
        self.authenticate_test_app(app)
        app.include_router(artifacts_router, prefix='/api/v1')
        app.state.documents = FakeCollection([{
            '_id': document_id, 'owner_id': settings.default_owner_id, 'status': 'ready', 'sha256': 'sha-test',
        }])
        app.state.pages = FakeCollection([{
            'document_id': document_id, 'owner_id': settings.default_owner_id, 'page_number': 1,
            'text': 'A real document passage with a supported fact.', 'has_text': True,
        }])
        app.state.generated_artifacts = FakeCollection()
        fake_client = SimpleNamespace(models=SimpleNamespace(generate_content=AsyncMock(return_value=SimpleNamespace(text='not json'))))
        with patch('app.api.routes.artifacts.get_settings', return_value=settings), patch(
            'app.api.routes.artifacts.gemini_client', return_value=_client_context(fake_client)
        ):
            with TestClient(app) as client:
                response = client.post(f'/api/v1/documents/{document_id}/summaries', json={'summary_type': 'short'})
        self.assertEqual(response.status_code, 502)
        self.assertIn('structured response', response.json()['detail'])

    def test_gemini_quota_error_is_returned_as_a_meaningful_rate_limit(self):
        document_id = ObjectId()
        settings = Settings(ai_provider='gemini', gemini_api_key='test-key')
        app = FastAPI()
        self.authenticate_test_app(app)
        app.include_router(artifacts_router, prefix='/api/v1')
        app.state.documents = FakeCollection([{
            '_id': document_id, 'owner_id': settings.default_owner_id, 'status': 'ready', 'sha256': 'sha-test',
        }])
        app.state.pages = FakeCollection([{
            'document_id': document_id, 'owner_id': settings.default_owner_id, 'page_number': 1,
            'text': 'A real document passage with a supported fact.', 'has_text': True,
        }])
        app.state.generated_artifacts = FakeCollection()
        fake_client = SimpleNamespace(models=SimpleNamespace(
            generate_content=AsyncMock(side_effect=GeminiServiceError(429, 'Gemini free-tier quota or rate limit reached.'))
        ))
        with patch('app.api.routes.artifacts.get_settings', return_value=settings), patch(
            'app.api.routes.artifacts.gemini_client', return_value=_client_context(fake_client)
        ):
            with TestClient(app) as client:
                response = client.post(f'/api/v1/documents/{document_id}/summaries', json={'summary_type': 'short'})
        self.assertEqual(response.status_code, 429)
        self.assertIn('quota or rate limit', response.json()['detail'])


if __name__ == '__main__':
    unittest.main()
