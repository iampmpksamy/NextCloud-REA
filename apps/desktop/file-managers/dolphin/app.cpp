// SPDX-License-Identifier: AGPL-3.0-only
#include "app.h"

#include <QElapsedTimer>
#include <QJsonDocument>
#include <QStandardPaths>
#include <utility>

App::App(QObject *parent)
    : QObject(parent)
{
    m_again.setSingleShot(true);
    m_again.setInterval(10000);
    connect(&m_again, &QTimer::timeout, this, &App::connectNow);
    connect(&m_line, &QLocalSocket::readyRead, this, &App::read);
    // Also if it never was connected
    connect(&m_line, &QLocalSocket::stateChanged, this, [this](QLocalSocket::LocalSocketState state) {
        if (state != QLocalSocket::UnconnectedState) {
            return;
        }
        m_again.start();
        m_answers.clear();
        m_roots.clear();
        if (std::exchange(m_told, false)) {
            Q_EMIT gone();
        }
    });
    connectNow();
}

App::~App()
{
    m_line.disconnect(this); // What would hear of its end is not there any more
}

void App::connectNow()
{
    const QString base = QStandardPaths::writableLocation(QStandardPaths::RuntimeLocation);
    m_line.connectToServer(base + QStringLiteral("/app/com.sixdainas.cloud/files.sock"));
    // Without an app that is known at once, and no change is announced
    if (m_line.state() == QLocalSocket::UnconnectedState) {
        m_again.start();
    }
}

void App::waitForRoots()
{
    QElapsedTimer time;
    time.start();
    while (!m_told && m_line.state() == QLocalSocket::ConnectedState && time.elapsed() < 200) {
        m_line.waitForReadyRead(50);
        read();
    }
}

bool App::isOurs(const QString &path) const
{
    for (const QString &root : m_roots) {
        if (path.startsWith(root)) {
            return true;
        }
    }
    return false;
}

bool App::ask(QJsonObject question, Answer answer)
{
    if (m_line.state() != QLocalSocket::ConnectedState) {
        return false;
    }
    m_count += 1;
    m_answers.insert(m_count, std::move(answer));
    question.insert(QStringLiteral("n"), m_count);
    m_line.write(QJsonDocument(question).toJson(QJsonDocument::Compact) + '\n');
    return true;
}

void App::read()
{
    while (m_line.canReadLine()) {
        const QJsonObject said = QJsonDocument::fromJson(m_line.readLine()).object();
        if (said.contains(QStringLiteral("roots"))) {
            m_told = true;
            m_roots.clear();
            const QJsonArray roots = said.value(QStringLiteral("roots")).toArray();
            for (const QJsonValue &root : roots) {
                m_roots.append(root.toString() + QLatin1Char('/'));
            }
            Q_EMIT news();
        } else if (const Answer answer = m_answers.take(said.value(QStringLiteral("n")).toInt())) {
            answer(said);
        }
    }
}
