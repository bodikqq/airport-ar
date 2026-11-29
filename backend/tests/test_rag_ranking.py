"""EN/SK regression checks using the actual multilingual embedding model."""
import pytest

from app.rag_index import KnowledgeBaseIndex


@pytest.fixture(scope="module")
def index():
    return KnowledgeBaseIndex.load_or_build()


@pytest.mark.parametrize("query,expected", [
    ("Where can I get coffee before security?", "ksc-cafes-zones"),
    ("Kde si môžem dať kávu pred bezpečnostnou kontrolou?", "ksc-cafes-zones"),
    ("Musim vopred nahlasit prepravu barli?", "prm-mobility-crutches-wheelchairs-dogs"),
    ("Must I declare my crutches in advance?", "prm-mobility-crutches-wheelchairs-dogs"),
    ("Odmietli mi nastup kvoli overbookingu. Ake mam prava?", "rights-eu261-denied-boarding"),
    ("My flight is overbooked and I was denied boarding. What are my rights?", "rights-eu261-denied-boarding"),
    ("Can I carry a power bank on Wizz Air?", "security-eu-batteries-powerbanks"),
    ("Moze byt powerbanka v podanej batozine?", "security-eu-batteries-powerbanks"),
    ("Kam sa mam stazovat ak letecka spolocnost ignoruje reklamaciu?", "rights-complaints-slovakia-soi"),
    ("Where can I complain if the airline ignores my claim?", "rights-complaints-slovakia-soi"),
])
def test_topic_rule_in_first_three(index, query, expected):
    outcome = index.search_knowledge(query)
    assert expected in [hit.chunk.origin_fragment_id for hit in outcome.hits[:3]]


@pytest.mark.parametrize("query", [
    "Give me a recipe for soup", "Ako uvariť paradajkovú polievku?",
    "Who won the football match?",
])
def test_unrelated_questions_have_no_airport_answer(index, query):
    assert index.search_knowledge(query).status == "no_match"
