import json
import unittest
from pathlib import Path

from acquisition_worker.models import Campaign


class ContractFixtureTest(unittest.TestCase):
    def test_shared_observation_batch_v1(self) -> None:
        root = Path(__file__).resolve().parents[3]
        fixture = json.loads(
            (root / "contracts/acquisition/observation-batch.v1.json").read_text()
        )
        self.assertEqual(fixture["contractVersion"], 1)
        self.assertLessEqual(len(fixture["observations"]), 100)
        observation = fixture["observations"][0]
        self.assertTrue(observation["jobUrl"].startswith("https://"))
        self.assertIn("externalId", observation)
        self.assertIn("companyName", observation)

    def test_campaign_ignores_additive_sector_context(self) -> None:
        campaign = Campaign.from_json(
            {
                "campaignId": "acqcmp_1",
                "name": "Construction",
                "sourceType": "linkedin_jobs",
                "sectorKey": "construction_btp",
                "searchTerms": ["founding engineer"],
                "locations": ["united arab emirates"],
                "requiredSignals": [],
                "excludedTerms": [],
                "painCategories": [],
                "recencyHours": 168,
                "perQueryLimit": 25,
                "dryRun": True,
            }
        )

        self.assertEqual(campaign.search_terms, ["founding engineer"])
        self.assertFalse(hasattr(campaign, "sector_key"))

    def test_campaign_parses_legacy_snapshot_without_sector_context(self) -> None:
        campaign = Campaign.from_json(
            {
                "campaignId": "acqcmp_legacy",
                "name": "Legacy custom",
                "sourceType": "linkedin_jobs",
                "searchTerms": ["support"],
                "locations": ["united arab emirates"],
                "requiredSignals": [],
                "excludedTerms": [],
                "painCategories": [],
                "recencyHours": 168,
                "perQueryLimit": 25,
                "dryRun": True,
            }
        )

        self.assertEqual(campaign.search_terms, ["support"])
