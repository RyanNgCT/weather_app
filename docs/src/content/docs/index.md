---
title: Weather Starter docs
description: A sample documentation page demonstrating Mermaid diagrams.
---

This sample page demonstrates Mermaid diagrams in Starlight.

## Flowchart

An illustrative weather lookup:

```mermaid
flowchart TD
    A[Open the app] --> B[Choose a location]
    B --> C[Request weather data]
    C --> D{Request successful?}
    D -->|Yes| E[Display weather]
    D -->|No| F[Show an error]
    F --> B
```

## Sequence diagram

An illustrative exchange between a visitor, the app, and a weather service:

```mermaid
sequenceDiagram
    actor Visitor
    participant App
    participant Weather as Weather service
    Visitor->>App: Choose a location
    App->>Weather: Request weather
    Weather-->>App: Return weather data
    App-->>Visitor: Display weather
```

Use the theme selector to see the diagrams adapt to light and dark mode.
