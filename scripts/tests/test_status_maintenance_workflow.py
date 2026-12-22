import unittest
from pathlib import Path

WORKFLOWS = Path(__file__).parents[2] / ".tangled/workflows"


class StatusSecretBoundaryTests(unittest.TestCase):
    def test_agent_step_sees_only_its_own_key(self) -> None:
        steps = (WORKFLOWS / "status.yml").read_text().split("  - name: ")
        write = next(step for step in steps if step.startswith("write\n"))
        self.assertIn("-e ANTHROPIC_API_KEY ", write)
        self.assertEqual(write.count(" -e "), 1)


if __name__ == "__main__":
    unittest.main()
