"""The templates that come with the application. Their text follows the same rules as any document."""

SAMPLES = {
    "meeting-notes": {
        "title": "Meeting notes",
        "about": "Agenda, decisions and next steps",
        "content": (
            "<p><strong>Date:</strong> </p><p><strong>People:</strong> </p>"
            "<h2>Agenda</h2><ol><li><p>First topic</p></li><li><p>Second topic</p></li></ol>"
            "<h2>Decisions</h2><ul><li><p>What we decided, and why</p></li></ul>"
            "<h2>Next steps</h2><table><tbody><tr><th><p>Task</p></th><th><p>Who</p></th><th><p>When</p></th></tr>"
            "<tr><td><p></p></td><td><p></p></td><td><p></p></td></tr>"
            "<tr><td><p></p></td><td><p></p></td><td><p></p></td></tr></tbody></table><p></p>"
        ),
    },
    "project-brief": {
        "title": "Project brief",
        "about": "Problem, goal, scope and risks",
        "content": (
            "<h2>Problem</h2><p>Who has it, and what it costs them today.</p>"
            "<h2>Goal</h2><p>What will be different when this is done, and how we will know.</p>"
            "<h2>Scope</h2><ul><li><p><strong>Included:</strong> </p></li><li><p><strong>Left out:</strong> </p></li></ul>"
            "<h2>Risks</h2><ul><li><p>What could go wrong, and what we would do</p></li></ul>"
            "<h2>Dates</h2><p>Start, first version and end.</p>"
        ),
    },
    "weekly-report": {
        "title": "Weekly report",
        "about": "Highlights, numbers, problems and next week",
        "content": (
            "<p><strong>Week of:</strong> </p>"
            "<h2>Highlights</h2><ul><li><p>The most important result first</p></li></ul>"
            "<h2>Numbers</h2><table><tbody><tr><th><p>Measure</p></th><th><p>Last week</p></th><th><p>This week</p></th></tr>"
            "<tr><td><p></p></td><td><p></p></td><td><p></p></td></tr></tbody></table>"
            "<h2>Problems</h2><p>What is blocked, and what help is needed.</p>"
            "<h2>Next week</h2><ol><li><p>First priority</p></li></ol>"
        ),
    },
}
