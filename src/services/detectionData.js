name: Duri.AI Retraining Pipeline

on:
  workflow_dispatch:
  schedule:
    # Every Sunday at 2:00 am Malaysia time (= Saturday 18:00 UTC; GitHub
    # cron is always UTC). Matches TRAINING_SCHEDULE in trainingRoutes.js.
    # GitHub may start scheduled runs a few minutes late.
    - cron: '0 18 * * 6'

jobs:
  train:
    runs-on: ubuntu-latest

    steps:
      - name: Checkout code
        uses: actions/checkout@v4

      - name: Setup Python 3.10
        uses: actions/setup-python@v5
        with:
          python-version: '3.10'

      - name: Install Dependencies
        run: |
          python -m pip install --upgrade pip
          pip install -r backend/ai/requirements.txt

      - name: Run AI Training Script
        env:
          SUPABASE_URL: ${{ secrets.SUPABASE_URL }}
          SUPABASE_SERVICE_ROLE_KEY: ${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}
        run: python backend/ai/retrain-model.py