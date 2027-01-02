// SPDX-License-Identifier: AGPL-3.0-only
// The line to the app. It knows how files stand, and answers over a socket: see docs/FILE-MANAGERS.md.
#pragma once

#include <QByteArray>
#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QLocalSocket>
#include <QObject>
#include <QStringList>
#include <QTimer>
#include <functional>

class App : public QObject
{
    Q_OBJECT
public:
    using Answer = std::function<void(const QJsonObject &)>;
    explicit App(QObject *parent = nullptr);
    ~App() override;
    bool isOurs(const QString &path) const;
    /// Never waits. The answer comes later, or not at all if the app ends. False: it is not there.
    bool ask(QJsonObject question, Answer answer);
    /// Waits for a moment until the app has said which folders it has. For a menu, which is made at once.
    void waitForRoots();

Q_SIGNALS:
    /// The app is there, or something has changed.
    void news();
    void gone();

private:
    void connectNow();
    void read();

    QLocalSocket m_line;
    QTimer m_again;
    QStringList m_roots;
    bool m_told = false; // Perhaps that there are none
    QHash<int, Answer> m_answers;
    int m_count = 0;
};
